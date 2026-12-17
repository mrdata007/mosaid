// Invented Achats "server" for tests and Playwright (no company data): purchase orders in every state, their
// receipts (draft / post / cancel, partial), the KPI figures, the aggregate, the calendar and the purchase
// history; A3d: priced lines (one older typed line kept), printed numbers, supplier references, activity
// clocks, the waiting / late filters and receipts per order. Every answer goes through the op's output schema
// (fixture() / the transport), so it cannot drift from the contract. The figures it derives (received, statuses,
// sums) stand in for the database in tests only: the app never sums. Writes replay on clientEventId as the
// database does (0052).
import {
  itemsPurchaseHistory,
  purchaseOrdersAggregate,
  purchaseOrdersCalendar,
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersCreate,
  purchaseOrdersGet,
  purchaseOrdersKpis,
  purchaseOrdersList,
  purchaseOrdersRemaining,
  purchaseOrdersSend,
  purchaseOrdersSetSupplierRef,
  purchaseOrdersUpdate,
  receiptsCancel,
  receiptsDraft,
  receiptsGet,
  receiptsList,
  receiptsPost,
  receiptsUpdate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { billId, supplierId } from '../comptabilite/fixtures';
import { DEMO_ITEMS, DEMO_UNITS } from '../ventes/fixtures';

export type DemoPo = NonNullable<OpOutput<typeof purchaseOrdersGet>>;
export type DemoReceipt = NonNullable<OpOutput<typeof receiptsGet>>;

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const poId = (n: number) => id('8030', n);
export const poLineId = (po: number, n: number) => id('8031', po * 100 + n);
export const receiptId = (n: number) => id('8032', n);

const SUPPLIER_NAMES = ['Bois du Moyen Atlas', 'Quincaillerie Derb Omar', 'Cuivrerie Fès', 'Transports Souss', 'Tissage Azilal'];
export const ME = 'Samir Démo';
const OTHER = 'Nadia Démo';
const dec = (n: number) => n.toFixed(3);
/** A3d printed numbers (the database builds them: 0099 app._doc_display_number). */
const printed = (prefix: 'BCF' | 'BRF', year: number | null, n: number | null) => (year === null || n === null ? null : `${prefix}-${year}-${String(n).padStart(4, '0')}`);
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });

type ActivityState = OpOutput<typeof purchaseOrdersList>['rows'][number]['activityState'];
/** The activity clock of each order (list rows only; the database reads the planned activities). */
const activity = new Map<string, ActivityState>();

/** The orders the screens open (one per state). */
export const FORM_POS = { draft: poId(1), late: poId(2), partial: poId(3), toBill: poId(4), billed: poId(5), closed: poId(6), cancelled: poId(7) } as const;

/**
 * A line as the database keeps it (0099): priced (unit price HT x qty and a VAT rate; the amounts made here
 * stand in for app._line_amounts in tests only) or an older typed one (TTC and VAT as printed, `typed: true`).
 */
type LineSeed = { item: number; qty: number; billed?: number } & ({ price: number; rate?: number } | { typed: true; total: number; vat: number });
type DemoLine = DemoPo['lines'][number];
function amounts(qty: number, price: number, rate: number) {
  const ht = Math.round(qty * price);
  const vat = Math.round((ht * rate) / 10000);
  return { htCentimes: ht, lineTotalCentimes: ht + vat, vatCentimes: vat };
}
function demoLine(poLine: string, position: number, l: LineSeed): DemoLine {
  const item = DEMO_ITEMS[l.item]!;
  return {
    poLineId: poLine,
    position,
    itemId: item.id,
    itemName: item.name,
    unitId: DEMO_UNITS[0]!.id,
    qty: dec(l.qty),
    ...('price' in l
      ? { priceSource: 'unit_price' as const, unitPriceCentimes: l.price, vatRateBp: l.rate ?? 2000, ...amounts(l.qty, l.price, l.rate ?? 2000) }
      : { priceSource: 'typed_total' as const, unitPriceCentimes: null, vatRateBp: null, htCentimes: l.total - l.vat, lineTotalCentimes: l.total, vatCentimes: l.vat }),
    orderedQtyBase: dec(l.qty),
    receivedQty: dec(0),
    billedQty: dec(l.billed ?? 0),
    remainingQtyBase: dec(l.qty),
    overQtyBase: dec(0),
  };
}
function po(
  n: number,
  s: { status: DemoPo['status']; supplier: number; number?: number; orderDate?: string | null; expectedDate?: string | null; buyer?: string; supplierRef?: string | null; activity?: ActivityState; lines: LineSeed[]; bills?: DemoPo['bills'] },
): DemoPo {
  activity.set(poId(n), s.activity ?? 'none');
  const lines = s.lines.map((l, i) => demoLine(poLineId(n, i + 1), i + 1, l));
  const total = lines.reduce((a, l) => a + l.lineTotalCentimes, 0);
  const vat = lines.reduce((a, l) => a + l.vatCentimes, 0);
  return {
    id: poId(n),
    number: s.number ?? null,
    year: s.number ? 2026 : null,
    displayNumber: printed('BCF', s.number ? 2026 : null, s.number ?? null),
    status: s.status,
    orderDate: s.orderDate ?? null,
    expectedDate: s.expectedDate ?? null,
    supplierId: supplierId(s.supplier),
    supplierName: SUPPLIER_NAMES[s.supplier - 1]!,
    supplierRef: s.supplierRef ?? null,
    totalCentimes: total,
    vatCentimes: vat,
    htCentimes: total - vat,
    buyerName: s.buyer ?? ME,
    receiptStatus: 'nothing',
    billingStatus: 'nothing_to_bill',
    note: null,
    createdByName: s.buyer ?? ME,
    createdAt: '2026-11-01T09:00:00.000Z',
    pricesIncludeVat: false,
    receipts: [],
    bills: s.bills ?? [],
    lines,
  };
}

function receipt(n: number, p: DemoPo, status: DemoReceipt['status'], number: number | null, qty: number[]): DemoReceipt {
  return {
    id: receiptId(n),
    number,
    year: number === null ? null : 2026,
    displayNumber: printed('BRF', number === null ? null : 2026, number),
    status,
    receiptDate: '2026-11-12',
    supplierId: p.supplierId,
    supplierName: p.supplierName,
    supplierRef: null,
    purchaseOrderId: p.id,
    needsCheck: false,
    locationId: null,
    lines: qty.map((q, i) => ({
      position: i + 1,
      itemId: p.lines[i]!.itemId,
      description: null,
      unitId: null,
      qty: dec(q),
      batchNumber: null,
      expiryDate: null,
      lineTotalCentimes: null,
      vatCentimes: null,
      poLineId: p.lines[i]!.poLineId,
      overQtyBase: dec(0),
      openDrafts: [],
    })),
  };
}

/** Seven orders, one per state the screens show, plus `extra` invented ones (pager width of the replica gates). */
export function demoPurchaseOrders(extra = 0): { pos: DemoPo[]; receipts: DemoReceipt[] } {
  const pos = [
    // the request keeps one older typed line (TTC / VAT as printed): the form shows it read only
    po(1, { status: 'draft', supplier: 1, expectedDate: '2026-11-25', lines: [{ item: 0, qty: 4, price: 200_000 }, { item: 1, qty: 12, typed: true, total: 288_000, vat: 48_000 }] }),
    po(2, { status: 'sent', supplier: 2, number: 41, orderDate: '2026-11-03', expectedDate: '2026-11-10', activity: 'overdue', lines: [{ item: 2, qty: 6, price: 60_000 }] }),
    po(3, { status: 'sent', supplier: 3, number: 42, orderDate: '2026-11-12', expectedDate: '2026-11-28', buyer: OTHER, supplierRef: 'DEV-5521', activity: 'today', lines: [{ item: 0, qty: 10, price: 200_000 }, { item: 2, qty: 5, price: 60_000 }] }),
    po(4, { status: 'sent', supplier: 1, number: 43, orderDate: '2026-11-14', expectedDate: '2026-11-20', activity: 'planned', lines: [{ item: 1, qty: 20, price: 20_000 }] }),
    po(5, { status: 'sent', supplier: 4, number: 44, orderDate: '2026-11-15', lines: [{ item: 1, qty: 8, price: 20_000, billed: 8 }], bills: [{ id: billId(6), number: 12, year: 2026, kind: 'invoice', status: 'confirmed', supplierRef: 'FAC-7781', invoiceDate: '2026-11-16', totalCentimes: 192_000 }] }),
    po(6, { status: 'closed', supplier: 5, number: 39, orderDate: '2026-10-20', lines: [{ item: 0, qty: 2, typed: true, total: 480_000, vat: 80_000, billed: 2 }] }),
    po(7, { status: 'cancelled', supplier: 2, number: 40, orderDate: '2026-10-28', buyer: OTHER, lines: [{ item: 2, qty: 3, price: 60_000 }] }),
  ];
  for (let i = 0; i < extra; i++) {
    const n = 100 + i;
    const sent = i % 4 !== 0;
    const day = String(1 + (i % 28)).padStart(2, '0');
    pos.push(po(n, { status: sent ? 'sent' : 'draft', supplier: 1 + (i % 5), number: sent ? 100 + i : undefined, orderDate: sent ? `2026-10-${day}` : null, buyer: i % 3 ? ME : OTHER, activity: (['none', 'planned', 'none', 'overdue', 'none', 'today'] as const)[i % 6], lines: [{ item: i % 3, qty: 1 + (i % 7), price: 100_000 }] }));
  }
  const p = (n: number) => pos.find((x) => x.id === poId(n))!;
  const receipts = [receipt(1, p(3), 'posted', 18, [4, 0]), receipt(2, p(4), 'posted', 19, [20]), receipt(3, p(5), 'posted', 20, [8]), receipt(4, p(6), 'posted', 15, [2]), receipt(5, p(3), 'draft', null, [2, 1])];
  return { pos, receipts };
}

type ListQuery = OpInput<typeof purchaseOrdersList>;

/** Number search as app._doc_number_matches: the printed form ('BCF-2026-0041'), '2026-41' or '41'. */
function numberMatches(r: { number: number | null; year: number | null; displayNumber: string | null }, text: string): boolean {
  const t = text.trim().toUpperCase();
  if (r.number === null) return false;
  if (r.displayNumber !== null && r.displayNumber.toUpperCase() === t) return true;
  const m = /^(?:(\d{4})-)?0*(\d+)$/.exec(t);
  return m !== null && Number(m[2]) === r.number && (m[1] === undefined || Number(m[1]) === r.year);
}

export interface AchatsOptions {
  extra?: number;
  /** Today in Casablanca (KPIs, send date), default 2026-11-18. */
  today?: string;
}

/** The whole Achats server over one in-memory state. */
export function achatsServer(opts: AchatsOptions = {}) {
  const today = opts.today ?? '2026-11-18';
  const seed = demoPurchaseOrders(opts.extra ?? 0);
  const pos = new Map(seed.pos.map((p) => [p.id, p]));
  const receipts = new Map(seed.receipts.map((r) => [r.id, r]));
  const events = new Map<string, { hash: string; answer: Answer }>();
  let seq = 0;
  let nextNumber = 300;

  function once(eventId: string, input: unknown, run: () => Answer, sameIdSameAnswer = false): Answer {
    const hash = JSON.stringify({ ...(input as object), clientEventId: undefined });
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash || sameIdSameAnswer ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  }

  /** received (posted receipts) per line, the two statuses, the receipts list of each order. */
  function refresh() {
    for (const p of pos.values()) {
      const mine = [...receipts.values()].filter((r) => r.purchaseOrderId === p.id);
      p.receipts = mine.map((r) => ({ id: r.id, number: r.number, year: r.year, displayNumber: r.displayNumber, status: r.status, receiptDate: r.receiptDate }));
      for (const l of p.lines) {
        const got = mine.filter((r) => r.status === 'posted').flatMap((r) => r.lines).filter((x) => x.poLineId === l.poLineId).reduce((a, x) => a + Number(x.qty ?? 0), 0);
        l.receivedQty = dec(got);
        // 0732: never a negative remainder, the excess apart
        l.remainingQtyBase = dec(Math.max(0, Number(l.orderedQtyBase) - got));
        l.overQtyBase = dec(Math.max(0, got - Number(l.orderedQtyBase)));
      }
      // receipts.get per line (app.receipt_over_qty, 0053; 0732 question figures): posted receipts of the order line, this one left out
      // per ORDER LINE (0732 review S1): all this receipt's lines on it, the same figures on each of them
      for (const r of mine) {
        for (const x of r.lines) {
          const ol = p.lines.find((l) => l.poLineId === x.poLineId);
          if (!ol) continue;
          const others = mine.filter((o) => o.status === 'posted' && o.id !== r.id).flatMap((o) => o.lines).filter((y) => y.poLineId === x.poLineId).reduce((a, y) => a + Number(y.qty ?? 0), 0);
          const here = r.lines.filter((y) => y.poLineId === x.poLineId).reduce((a, y) => a + Number(y.qty ?? 0), 0);
          x.orderLineQtyBase = dec(here);
          x.orderedQtyBase = ol.orderedQtyBase;
          x.receivedQtyBase = dec(others);
          x.overQtyBase = dec(Math.max(0, others + here - Number(ol.orderedQtyBase)));
        }
      }
      const rec = p.lines.map((l) => Number(l.receivedQty));
      const some = rec.some((x) => x > 0);
      p.receiptStatus = !p.lines.length || !some ? 'nothing' : p.lines.every((l) => Number(l.receivedQty) >= Number(l.orderedQtyBase)) ? 'full' : 'partial';
      const left = p.lines.some((l) => Number(l.receivedQty) > Number(l.billedQty));
      p.billingStatus = left ? 'to_bill' : some ? 'fully_billed' : 'nothing_to_bill';
    }
  }
  refresh();

  const row = (p: DemoPo): OpOutput<typeof purchaseOrdersList>['rows'][number] => {
    const { note: _n, createdByName: _c, createdAt: _t, pricesIncludeVat: _v, receipts: _r, bills: _b, lines: _l, ...r } = p;
    return { ...r, activityState: activity.get(p.id) ?? 'none' };
  };
  const dateOf = (p: DemoPo) => p.orderDate ?? '2026-11-18';

  function matching(filters: readonly string[], search: { field: string; text: string } | null | undefined, aggregate = false): DemoPo[] {
    let rows = [...pos.values()];
    if (filters.includes('mine')) rows = rows.filter((p) => p.buyerName === ME);
    const status = filters.filter((f) => ['draft', 'sent', 'closed', 'cancelled'].includes(f));
    if (status.length) rows = rows.filter((p) => status.includes(p.status));
    else if (aggregate) rows = rows.filter((p) => p.status !== 'cancelled');
    if (filters.includes('to_receive')) rows = rows.filter((p) => p.status === 'sent' && p.receiptStatus !== 'full');
    if (filters.includes('to_bill')) rows = rows.filter((p) => p.billingStatus === 'to_bill');
    if (search?.field === 'supplier') rows = rows.filter((p) => p.supplierName.toLowerCase().includes(search.text.toLowerCase()));
    if (filters.includes('to_send')) rows = rows.filter((p) => p.status === 'draft' && !p.rfqSentAt);
    // waiting / late = the KPI rules word for word (sent, not fully received, expected today or later or none / before today)
    if (filters.includes('waiting')) rows = rows.filter((p) => p.status === 'sent' && p.receiptStatus !== 'full' && (p.expectedDate === null || p.expectedDate >= today));
    if (filters.includes('late')) rows = rows.filter((p) => p.status === 'sent' && p.receiptStatus !== 'full' && p.expectedDate !== null && p.expectedDate < today);
    if (search?.field === 'number') rows = rows.filter((p) => numberMatches(p, search.text));
    return rows;
  }

  function list(q: ListQuery) {
    let rows = matching(q.filters, q.search);
    const groupBy = q.groupBy;
    const keyOf = (p: DemoPo) => (groupBy === 'supplier' ? p.supplierId : p.status);
    const sum = (rs: DemoPo[]) => ({ count: rs.length, htCentimes: rs.reduce((a, p) => a + p.htCentimes, 0), ttcCentimes: rs.reduce((a, p) => a + p.totalCentimes, 0) });
    const totals = sum(rows);
    const groups = groupBy
      ? [...new Map(rows.map((p) => [keyOf(p), p])).values()].map((p) => ({ key: keyOf(p), label: groupBy === 'supplier' ? p.supplierName : p.status, ...sum(rows.filter((x) => keyOf(x) === keyOf(p))) }))
      : [];
    if (groupBy && q.groupKey) rows = rows.filter((p) => keyOf(p) === q.groupKey!.value);
    const dir = q.sort.dir === 'asc' ? 1 : -1;
    const key = (p: DemoPo): string | number => (q.sort.field === 'total' ? p.totalCentimes : q.sort.field === 'supplier' ? p.supplierName : q.sort.field === 'number' ? (p.number ?? 0) : q.sort.field === 'status' ? p.status : dateOf(p));
    rows.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      return (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id)) * dir;
    });
    return { rows: rows.slice(q.offset, q.offset + q.limit).map(row), total: rows.length, groups, totals };
  }

  function setLines(p: DemoPo, lines: OpInput<typeof purchaseOrdersCreate>['lines']) {
    p.lines = lines.map((l, i) => ({
      poLineId: id('8033', ++seq),
      position: i + 1,
      itemId: 'itemId' in l ? l.itemId : null,
      itemName: 'itemId' in l ? DEMO_ITEMS.find((x) => x.id === l.itemId)?.name ?? '' : l.serviceLabel,
      unitId: 'unitId' in l ? l.unitId : null,
      serviceUnit: 'serviceUnit' in l ? l.serviceUnit : null,
      qty: dec(l.qty),
      // A3d: a priced line's amounts come from the server; the demo makes HT ones the same way (HT x rate, rounded).
      ...('lineTotalCentimes' in l
        ? { priceSource: 'typed_total' as const, unitPriceCentimes: null, vatRateBp: null, htCentimes: l.lineTotalCentimes - l.vatCentimes, lineTotalCentimes: l.lineTotalCentimes, vatCentimes: l.vatCentimes }
        : (() => {
            const ht = Math.round(l.qty * l.unitPriceCentimes);
            const vat = Math.round((ht * l.vatRateBp) / 10000);
            return { priceSource: 'unit_price' as const, unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, htCentimes: ht, lineTotalCentimes: ht + vat, vatCentimes: vat };
          })()),
      orderedQtyBase: dec(l.qty),
      receivedQty: dec(0),
      billedQty: dec(0),
      remainingQtyBase: dec(l.qty),
      overQtyBase: dec(0),
    }));
    p.totalCentimes = p.lines.reduce((a, l) => a + l.lineTotalCentimes, 0);
    p.vatCentimes = p.lines.reduce((a, l) => a + l.vatCentimes, 0);
    p.htCentimes = p.totalCentimes - p.vatCentimes;
  }

  const kpis = (): OpOutput<typeof purchaseOrdersKpis> => {
    const counts = (rs: DemoPo[]) => ({
      toSend: rs.filter((p) => p.status === 'draft' && !p.rfqSentAt).length,
      waiting: rs.filter((p) => p.status === 'sent' && p.receiptStatus !== 'full' && (p.expectedDate === null || p.expectedDate >= today)).length,
      late: rs.filter((p) => p.status === 'sent' && p.receiptStatus !== 'full' && p.expectedDate !== null && p.expectedDate < today).length,
    });
    const all = [...pos.values()];
    const from = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
    const week = all.filter((p) => (p.status === 'sent' || p.status === 'closed') && p.orderDate !== null && p.orderDate >= from && p.orderDate <= today);
    const bought = week.reduce((a, p) => a + p.totalCentimes, 0);
    return { ...counts(all), mine: counts(all.filter((p) => p.buyerName === ME)), avgOrderCentimes: week.length ? Math.round(bought / week.length) : null, bought7dCentimes: bought, leadDays: week.length ? 1.5 : null, sent7d: week.length };
  };

  const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  function dimKey(p: DemoPo, dim: string): [string | null, string | null] {
    if (dim === 'supplier') return [p.supplierId, p.supplierName];
    if (dim === 'status') return [p.status, p.status];
    if (dim === 'year') return [dateOf(p).slice(0, 4), dateOf(p).slice(0, 4)];
    const m = dateOf(p).slice(0, 7);
    return [m, `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`];
  }
  function aggregate(i: OpInput<typeof purchaseOrdersAggregate>): OpOutput<typeof purchaseOrdersAggregate> {
    const rows = matching(i.filters, i.search, true).filter((p) => (!i.dateFrom || dateOf(p) >= i.dateFrom) && (!i.dateTo || dateOf(p) <= i.dateTo));
    const measure = (ps: { p: DemoPo; lines: DemoPo['lines'] }[]) => ({
      count: new Set(ps.map((x) => x.p.id)).size,
      htCentimes: ps.reduce((a, x) => a + x.lines.reduce((b, l) => b + l.lineTotalCentimes - l.vatCentimes, 0), 0),
      vatCentimes: ps.reduce((a, x) => a + x.lines.reduce((b, l) => b + l.vatCentimes, 0), 0),
      ttcCentimes: ps.reduce((a, x) => a + x.lines.reduce((b, l) => b + l.lineTotalCentimes, 0), 0),
      orderedQty: dec(ps.reduce((a, x) => a + x.lines.reduce((b, l) => b + Number(l.orderedQtyBase), 0), 0)),
      receivedQty: dec(ps.reduce((a, x) => a + x.lines.reduce((b, l) => b + Number(l.receivedQty), 0), 0)),
    });
    // with 'item', one entry per order line; otherwise one per order
    const usesItem = i.rows === 'item' || i.cols === 'item';
    const entries = rows.flatMap((p) => (usesItem ? p.lines.map((l) => ({ p, lines: [l] })) : [{ p, lines: p.lines }]));
    const key = (e: { p: DemoPo; lines: DemoPo['lines'] }, dim: string | null): [string | null, string | null] => (dim === null ? [null, null] : dim === 'item' ? [e.lines[0]!.itemId, e.lines[0]!.itemName] : dimKey(e.p, dim));
    const cells = new Map<string, { rowKey: string | null; rowLabel: string | null; colKey: string | null; colLabel: string | null; items: typeof entries }>();
    for (const e of entries) {
      const [rk, rl] = key(e, i.rows);
      const [ck, cl] = key(e, i.cols);
      const k = `${rk}|${ck}`;
      const c = cells.get(k) ?? { rowKey: rk, rowLabel: rl, colKey: ck, colLabel: cl, items: [] };
      c.items.push(e);
      cells.set(k, c);
    }
    return {
      cells: [...cells.values()].map(({ items, ...c }) => ({ ...c, ...measure(items) })),
      truncated: false,
      totals: measure(rows.map((p) => ({ p, lines: p.lines }))),
    };
  }

  const remaining = (p: DemoPo) =>
    p.lines.flatMap((l) => l.itemId === null ? [] : [{
      poLineId: l.poLineId,
      itemId: l.itemId,
      orderedQtyBase: l.orderedQtyBase,
      receivedQtyBase: l.receivedQty,
      remainingQtyBase: dec(Math.max(0, Number(l.orderedQtyBase) - Number(l.receivedQty))),
      overQtyBase: dec(Math.max(0, Number(l.receivedQty) - Number(l.orderedQtyBase))),
    }]);

  const receiptRow = (r: DemoReceipt): OpOutput<typeof receiptsList>['rows'][number] => {
    const { locationId: _l, lines: _x, ...rest } = r;
    return rest;
  };

  const entries: FixtureEntry[] = [
    fixture(purchaseOrdersList, (q) => list(q)),
    fixture(purchaseOrdersGet, (i) => pos.get(i.purchaseOrderId) ?? null),
    fixture(purchaseOrdersKpis, () => kpis()),
    fixture(purchaseOrdersAggregate, (i) => aggregate(i)),
    fixture(purchaseOrdersCalendar, (i) => ({
      rows: matching(i.filters, i.search)
        .filter((p) => dateOf(p) >= i.dateFrom && dateOf(p) <= i.dateTo)
        .map((p) => ({ id: p.id, date: dateOf(p), number: p.number, year: p.year, displayNumber: p.displayNumber, status: p.status, supplierName: p.supplierName, expectedDate: p.expectedDate, ttcCentimes: p.totalCentimes, receiptStatus: p.receiptStatus, billingStatus: p.billingStatus })),
      truncated: false,
    })),
    fixture(purchaseOrdersRemaining, (i) => {
      const p = pos.get(i.purchaseOrderId);
      return p ? remaining(p) : [];
    }),
    fixture(itemsPurchaseHistory, (i) =>
      [...pos.values()]
        .filter((p) => (p.status === 'sent' || p.status === 'closed') && (!i.supplierId || p.supplierId === i.supplierId))
        .flatMap((p) => p.lines.filter((l) => l.itemId === i.itemId).map((l) => ({ p, l })))
        .sort((a, b) => (dateOf(a.p) < dateOf(b.p) ? 1 : -1))
        .slice(0, i.limit)
        .map(({ p, l }) => ({ purchaseOrderId: p.id, date: dateOf(p), number: p.number!, year: p.year!, displayNumber: p.displayNumber, status: p.status as 'sent' | 'closed', supplierId: p.supplierId, supplierName: p.supplierName, unitId: l.unitId!, qty: l.qty, lineTotalCentimes: l.lineTotalCentimes, vatCentimes: l.vatCentimes, unitPriceHtCentimes: Math.round((l.lineTotalCentimes - l.vatCentimes) / Number(l.qty)) })),
    ),
    {
      op: purchaseOrdersCreate,
      answer: (raw) => {
        const i = raw as OpInput<typeof purchaseOrdersCreate>;
        return once(i.clientEventId, i, () => {
          const n = 900 + ++seq;
          const supplier = Number(i.supplierId.slice(-12));
          const p = po(n, { status: 'draft', supplier: supplier >= 1 && supplier <= 5 ? supplier : 1, expectedDate: i.expectedDate, supplierRef: i.supplierRef ?? null, lines: [] });
          setLines(p, i.lines);
          pos.set(p.id, p);
          refresh();
          return data({ id: p.id });
        });
      },
    },
    {
      op: purchaseOrdersUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof purchaseOrdersUpdate>;
        return once(i.clientEventId, i, () => {
          const p = pos.get(i.purchaseOrderId);
          if (!p) return fail(404, 'not_found');
          if (p.status !== 'draft') return fail(409, 'invalid_transition');
          setLines(p, i.lines);
          p.expectedDate = i.expectedDate;
          // absent or null clears it, as expectedDate
          p.supplierRef = i.supplierRef ?? null;
          refresh();
          return data({ ok: true });
        });
      },
    },
    {
      op: purchaseOrdersSend,
      answer: (raw) => {
        const i = raw as OpInput<typeof purchaseOrdersSend>;
        return once(i.clientEventId, i, () => {
          const p = pos.get(i.purchaseOrderId);
          if (!p) return fail(404, 'not_found');
          if (p.status !== 'draft') return fail(409, 'already_decided');
          if (!p.lines.length) return fail(409, 'empty_document');
          p.status = 'sent';
          p.number = ++nextNumber;
          p.year = 2026;
          p.displayNumber = printed('BCF', 2026, p.number);
          p.orderDate = today;
          refresh();
          return data({ number: p.number });
        });
      },
    },
    {
      op: purchaseOrdersCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof purchaseOrdersCancel>;
        return once(i.clientEventId, i, () => {
          const p = pos.get(i.purchaseOrderId);
          if (!p) return fail(404, 'not_found');
          if (p.status !== 'draft' && p.status !== 'sent') return fail(409, 'invalid_transition');
          p.status = 'cancelled';
          return data({ ok: true });
        });
      },
    },
    {
      op: purchaseOrdersClose,
      answer: (raw) => {
        const p = pos.get((raw as OpInput<typeof purchaseOrdersClose>).purchaseOrderId);
        if (!p) return fail(404, 'not_found');
        if (p.status !== 'sent') return fail(409, 'invalid_transition');
        p.status = 'closed';
        return data({ ok: true });
      },
    },
    {
      op: purchaseOrdersSetSupplierRef,
      answer: (raw) => {
        const i = raw as OpInput<typeof purchaseOrdersSetSupplierRef>;
        const p = pos.get(i.purchaseOrderId);
        if (!p) return fail(404, 'not_found');
        if (p.status !== 'draft' && p.status !== 'sent') return fail(409, 'invalid_transition');
        p.supplierRef = i.supplierRef;
        return data({ ok: true });
      },
    },
    fixture(receiptsList, (q) => {
      let rows = [...receipts.values()];
      // A3d: only the receipts of that order
      if (q.purchaseOrderId) rows = rows.filter((r) => r.purchaseOrderId === q.purchaseOrderId);
      if (q.search?.field === 'number') rows = rows.filter((r) => numberMatches(r, q.search!.text));
      const st = q.filters.filter((f) => ['draft', 'posted', 'cancelled'].includes(f));
      if (st.length) rows = rows.filter((r) => st.includes(r.status));
      if (q.search?.field === 'supplier') rows = rows.filter((r) => (r.supplierName ?? '').toLowerCase().includes(q.search!.text.toLowerCase()));
      rows.sort((a, b) => ((a.receiptDate ?? '') < (b.receiptDate ?? '') ? 1 : -1));
      return { rows: rows.slice(q.offset, q.offset + q.limit).map(receiptRow), total: rows.length, groups: [], totals: null };
    }),
    fixture(receiptsGet, (i) => {
      // the figures of the question are read fresh, as the database computes them at each read
      refresh();
      return receipts.get(i.receiptId) ?? null;
    }),
    {
      op: receiptsDraft,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsDraft>;
        // the database itself replays on the event id: the same id -> the same receipt
        return once(
          i.clientEventId,
          i,
          () => {
            const p = i.purchaseOrderId ? pos.get(i.purchaseOrderId) : undefined;
            const r: DemoReceipt = {
              id: id('8034', ++seq),
              number: null,
              year: null,
              displayNumber: null,
              status: 'draft',
              receiptDate: today,
              supplierId: i.supplierId,
              supplierName: p?.supplierName ?? null,
              supplierRef: null,
              purchaseOrderId: i.purchaseOrderId,
              needsCheck: false,
              locationId: null,
              lines: i.lines.map((l, n) => ({ position: n + 1, itemId: l.itemId, description: l.description, unitId: l.unitId, qty: dec(l.qty), batchNumber: l.batchNumber, expiryDate: l.expiryDate, lineTotalCentimes: null, vatCentimes: null, poLineId: l.poLineId, overQtyBase: dec(0), openDrafts: [] })),
            };
            receipts.set(r.id, r);
            refresh();
            return data({ id: r.id });
          },
          true,
        );
      },
    },
    {
      op: receiptsUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsUpdate>;
        return once(i.clientEventId, i, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'already_decided');
          if (i.lines) r.lines = i.lines.map((l, n) => ({ position: n + 1, itemId: l.itemId, description: l.description, unitId: l.unitId, qty: dec(l.qty), batchNumber: l.batchNumber, expiryDate: l.expiryDate, lineTotalCentimes: l.lineTotalCentimes, vatCentimes: l.vatCentimes, poLineId: l.poLineId, overQtyBase: dec(0), openDrafts: [] }));
          r.needsCheck = false;
          refresh();
          return data({ ok: true });
        });
      },
    },
    {
      op: receiptsPost,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsPost>;
        // 0732: the event's content is the receipt only (the yes may come back on the same id), as the database's hash
        return once(i.clientEventId, { receiptId: i.receiptId }, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'already_decided');
          // 0732 (GA-03): beyond what is still open on an order line without the yes -> refused, nothing written
          refresh();
          if (!i.confirmOver && r.lines.some((l) => Number(l.overQtyBase ?? 0) > 0)) return fail(409, 'over_receipt_unconfirmed');
          r.status = 'posted';
          r.number = ++nextNumber;
          r.year = 2026;
          r.displayNumber = printed('BRF', 2026, r.number);
          refresh();
          return data({ number: r.number });
        });
      },
    },
    {
      op: receiptsCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsCancel>;
        return once(i.clientEventId, i, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status === 'cancelled') return fail(409, 'already_decided');
          r.status = 'cancelled';
          refresh();
          return data({ ok: true });
        });
      },
    },
  ];
  return { entries, pos, receipts };
}
