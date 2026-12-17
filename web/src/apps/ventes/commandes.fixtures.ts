// Invented sales orders for tests and Playwright (no company data). orders.list / orders.aggregate are
// answered the way the API does it (filters mine / status / to_invoice, search, sort, page, groups with
// sums; with no status filter a cancelled order is left out, as 0058); orders.get gives one order per state;
// orders.calendar as the list over a period; orders.cancel / orders.close / orders.lock / orders.unlock
// change the order in memory with the database's refusals (invalid_transition when not open or locked,
// document_linked when a posted delivery note or an invoice exists; 0059). Every answer is still parsed by
// the op's output schema. Test data only: the app never sums.
import { ordersAggregate, ordersCalendar, ordersCancel, ordersClose, ordersGet, ordersList, ordersLock, ordersUnlock, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { demoActivityState, demoOrderNumber, DEMO_CUSTOMERS, DEMO_ITEMS, DEMO_UNITS } from './fixtures';
import { lineAmountOf } from './wholesale/pricing';

type Row = OpOutput<typeof ordersList>['rows'][number];
export type DemoOrder = NonNullable<OpOutput<typeof ordersGet>>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const INVOICE = ['to_invoice', 'fully_invoiced', 'to_invoice', 'nothing_to_invoice'] as const;

export function demoOrders(count = 95): Row[] {
  return Array.from({ length: count }, (_, i) => {
    const ht = 120_000 + ((i * 6271) % 800_000);
    const vat = Math.round(ht * 0.2);
    const status = i % 23 === 11 ? 'cancelled' : i % 13 === 5 ? 'closed' : 'open';
    const invoiceStatus = status === 'cancelled' ? 'nothing_to_invoice' : INVOICE[i % INVOICE.length]!;
    const day = 1 + (i % 28);
    const c = DEMO_CUSTOMERS[i % DEMO_CUSTOMERS.length]!;
    return {
      id: uuid(3000 + i),
      number: 300 + i,
      year: 2026,
      displayNumber: demoOrderNumber(300 + i),
      status,
      orderDate: `2026-10-${String(day).padStart(2, '0')}`,
      customerId: c.id,
      customerName: c.name,
      quoteId: null,
      htCentimes: ht,
      vatCentimes: vat,
      ttcCentimes: ht + vat,
      invoiceStatus,
      toInvoiceQty: invoiceStatus === 'to_invoice' ? '2.000' : '0.000',
      toInvoiceHtCentimes: invoiceStatus === 'to_invoice' ? Math.round(ht / 2) : 0,
      activityState: demoActivityState(i),
    };
  });
}

type Query = OpInput<typeof ordersList>;

/** The list's filter + search condition (as app._order_list_match, 0057; hideCancelled = the aggregate rule of 0058). */
export function orderMatches(r: Row, filters: readonly string[], search: { field: string; text: string } | null | undefined, hideCancelled = false): boolean {
  const statuses = filters.filter((f) => f === 'open' || f === 'closed' || f === 'cancelled');
  if (statuses.length > 0 && !statuses.includes(r.status)) return false;
  if (statuses.length === 0 && hideCancelled && r.status === 'cancelled') return false;
  if (filters.includes('to_invoice') && r.invoiceStatus !== 'to_invoice') return false;
  if (!search) return true;
  if (search.field === 'customer') return r.customerName.toLowerCase().includes(search.text.toLowerCase());
  const m = /^(?:BC-)?(?:(\d{4})-)?0*(\d+)$/i.exec(search.text.trim());
  return m !== null && Number(m[2]) === r.number && (m[1] === undefined || Number(m[1]) === r.year);
}

export function answerOrders(all: Row[], q: Partial<Query>): OpOutput<typeof ordersList> {
  let rows = all.filter((r) => orderMatches(r, q.filters ?? [], q.search));
  const sort = q.sort ?? { field: 'date', dir: 'desc' };
  const key = (r: Row): string | number =>
    sort.field === 'number' ? r.number : sort.field === 'customer' ? r.customerName : sort.field === 'total' ? r.ttcCentimes : sort.field === 'status' ? r.status : `${r.orderDate}|${String(r.number).padStart(6, '0')}`;
  rows = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1));
  const gk = (r: Row) => (q.groupBy === 'customer' ? r.customerId : r.status);
  const groups =
    q.groupBy == null
      ? []
      : [...new Set(rows.map(gk))].map((k) => {
          const inG = rows.filter((r) => gk(r) === k);
          return { key: k, label: q.groupBy === 'customer' ? inG[0]!.customerName : k, count: inG.length, htCentimes: inG.reduce((n, r) => n + r.htCentimes, 0), ttcCentimes: inG.reduce((n, r) => n + r.ttcCentimes, 0) };
        });
  if (q.groupBy != null && q.groupKey) rows = rows.filter((r) => gk(r) === q.groupKey!.value);
  const totals = { count: rows.length, htCentimes: rows.reduce((n, r) => n + r.htCentimes, 0), ttcCentimes: rows.reduce((n, r) => n + r.ttcCentimes, 0) };
  const offset = q.offset ?? 0;
  const limit = q.limit ?? 80;
  return { rows: rows.slice(offset, offset + limit), total: rows.length, groups, totals };
}

export function ordersFixture(all = demoOrders()): FixtureEntry {
  return fixture(ordersList, (q) => answerOrders(all, q));
}

export function ordersAggregateFixture(all = demoOrders()): FixtureEntry {
  return fixture(ordersAggregate, (q) => {
    // the period (both ends kept) as the server's order-date condition
    const rows = all.filter((r) => orderMatches(r, q.filters, q.search, true) && (q.dateFrom === null || r.orderDate >= q.dateFrom) && (q.dateTo === null || r.orderDate <= q.dateTo));
    // GW3 (V-14): two invented salespeople, by the customer's place in the demo list
    const sp = (r: Row) => (DEMO_CUSTOMERS.findIndex((c) => c.id === r.customerId) % 2 === 0 ? { key: uuid(4100), label: 'Karim Terrain' } : { key: uuid(4101), label: 'Samir Démo' });
    const keyOf = (r: Row, dim: string) =>
      dim === 'salesperson' ? sp(r) : dim === 'status' ? { key: r.status, label: r.status } : dim === 'customer' ? { key: r.customerId, label: r.customerName } : dim === 'month' ? { key: r.orderDate.slice(0, 7), label: r.orderDate.slice(0, 7) } : { key: r.orderDate.slice(0, 4), label: r.orderDate.slice(0, 4) };
    const cells = new Map<string, OpOutput<typeof ordersAggregate>['cells'][number]>();
    for (const r of rows) {
      const rk = keyOf(r, q.rows);
      const ck = q.cols ? keyOf(r, q.cols) : null;
      const id = `${rk.key}|${ck?.key ?? ''}`;
      const c = cells.get(id) ?? { rowKey: rk.key, rowLabel: rk.label, colKey: ck?.key ?? null, colLabel: ck?.label ?? null, count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, toInvoiceHtCentimes: 0, notInvoicedHtCentimes: 0 };
      c.count += 1;
      c.htCentimes += r.htCentimes;
      c.vatCentimes += r.vatCentimes;
      c.ttcCentimes += r.ttcCentimes;
      c.toInvoiceHtCentimes = (c.toInvoiceHtCentimes ?? 0) + r.toInvoiceHtCentimes;
      // no posted credit note in the demo orders: nothing re-opened, the same figure
      c.notInvoicedHtCentimes = (c.notInvoicedHtCentimes ?? 0) + r.toInvoiceHtCentimes;
      cells.set(id, c);
    }
    const sum = (f: 'htCentimes' | 'vatCentimes' | 'ttcCentimes' | 'toInvoiceHtCentimes') => rows.reduce((n, r) => n + r[f], 0);
    return {
      cells: [...cells.values()],
      truncated: false,
      totals: { count: rows.length, htCentimes: sum('htCentimes'), vatCentimes: sum('vatCentimes'), ttcCentimes: sum('ttcCentimes'), toInvoiceHtCentimes: sum('toInvoiceHtCentimes'), notInvoicedHtCentimes: sum('toInvoiceHtCentimes') },
    };
  });
}

/** The delivery note of a demo order: one per order (its id derived from the order's), for the V5 invoicing server. */
export const demoDeliveryId = (orderId: string) => `00000000-0000-4000-8001-${orderId.slice(-12)}`;
/** An order line id (unique per order and position, as the database's). */
export const demoOrderLineId = (orderId: string, position: number) => `00000000-0000-4000-8006-${orderId.slice(-10)}${String(position).padStart(2, '0')}`;

/**
 * Orders the form screens open in tests: one per state (invented). `open` = nothing delivered yet
 * (cancellable); `locked` = the same, locked (0059: "Déverrouiller", no Annuler, the "Verrouillé" pill).
 */
export const FORM_ORDERS = {
  toInvoice: uuid(3900),
  invoiced: uuid(3901),
  cancelled: uuid(3902),
  open: uuid(3903),
  locked: uuid(3904),
} as const;

/** One order in the given state: two lines, a delivery note, and an invoice once invoiced. */
export function demoOrder(kind: keyof typeof FORM_ORDERS, row: Row = demoOrders(1)[0]!): DemoOrder {
  const { activityState: _list, ...base } = row;
  const invoiced = kind === 'invoiced';
  const fresh = kind === 'open' || kind === 'locked';
  const delivered = kind === 'cancelled' || fresh ? '0.000' : '2.000';
  const line = (position: number, item: (typeof DEMO_ITEMS)[number], qty: string, price: number) => {
    const ht = lineAmountOf(qty, price);
    // line-unit figures; line 1 is sold in packs of 12, so its base figures (the item's unit) are x 12
    const deliveredLine = position === 1 ? delivered : qty === '8.000' && kind !== 'cancelled' && !fresh ? qty : '0.000';
    const invoicedLine = invoiced ? qty : '0.000';
    const toInvoiceLine = invoiced || kind === 'cancelled' || fresh ? '0.000' : position === 1 ? delivered : '8.000';
    const base = (v: string) => (position === 1 ? (Number(v) * 12).toFixed(3) : v);
    const deliveredQty = base(deliveredLine);
    const invoicedQty = base(invoicedLine);
    const toInvoiceQty = base(toInvoiceLine);
    return {
      position,
      itemId: item.id,
      description: item.name,
      unitId: DEMO_UNITS[0]!.id,
      qty,
      unitPriceCentimes: price,
      vatRateBp: 2000,
      htCentimes: ht,
      vatCentimes: Math.round(ht * 0.2),
      ttcCentimes: Math.round(ht * 1.2),
      orderLineId: demoOrderLineId(FORM_ORDERS[kind], position),
      orderedQty: qty,
      // 0077: these demo figures follow delivered quantities (to invoice = delivered - invoiced)
      invoicePolicy: 'delivery' as const,
      deliveredQty,
      invoicedQty,
      toInvoiceQty,
      // the API's line-unit figures (verdict V4 (a)): the web shows these and never converts
      deliveredLineQty: deliveredLine,
      invoicedLineQty: invoicedLine,
      toInvoiceLineQty: toInvoiceLine,
      returnedLineQty: '0.000',
    };
  };
  const lines = [line(1, DEMO_ITEMS[0]!, '2.000', 450000), line(2, DEMO_ITEMS[1]!, '8.000', 65000)];
  return {
    ...base,
    id: FORM_ORDERS[kind],
    number: 87,
    displayNumber: demoOrderNumber(87),
    status: kind === 'cancelled' ? 'cancelled' : 'open',
    locked: kind === 'locked',
    customerId: DEMO_CUSTOMERS[0]!.id,
    customerName: DEMO_CUSTOMERS[0]!.name,
    orderDate: '2026-11-16',
    quoteId: uuid(952),
    htCentimes: 1420000,
    vatCentimes: 284000,
    ttcCentimes: 1704000,
    invoiceStatus: invoiced ? 'fully_invoiced' : kind === 'cancelled' || fresh ? 'nothing_to_invoice' : 'to_invoice',
    toInvoiceQty: invoiced || kind === 'cancelled' || fresh ? '0.000' : '10.000',
    toInvoiceHtCentimes: invoiced || kind === 'cancelled' || fresh ? 0 : 1420000,
    quoteDisplayNumber: 'DV-2026-1042',
    projectId: null,
    createdAt: '2026-11-16T10:31:00Z',
    lines,
    deliveries: fresh ? [] : [{ id: demoDeliveryId(FORM_ORDERS[kind]), displayNumber: kind === 'cancelled' ? null : 'BL-2026-0031', status: kind === 'cancelled' ? 'cancelled' : 'posted' }],
    invoices: invoiced ? [{ id: uuid(3960), kind: 'invoice', displayNumber: 'FA-2026-0012', status: 'posted' }] : [],
    // 1568 (orders.get): no deposit yet; the room is the largest TTC a new deposit may have (strictly under the TTC)
    depositsLiveCentimes: 0,
    depositsAvailableCentimes: 0,
    depositRoomCentimes: invoiced || kind === 'cancelled' ? 0 : 1704000 - 1,
  };
}

/**
 * Invoice policies (0077) on the `open` demo order (nothing delivered, nothing invoiced), one line per
 * kind given, as the server would send them: 'order' = an item of 8 invoiced on the ordered quantity
 * (to invoice 8); 'delivery' = the same item on delivered quantities, not delivered (to invoice 0);
 * 'half' = 'delivery' with 4 of 8 delivered (to invoice 4); 'service' = a service line of 1 (no item).
 */
export function demoPolicyOrder(kinds: readonly ('order' | 'delivery' | 'half' | 'service')[]): DemoOrder {
  const base = demoOrder('open');
  type Line = DemoOrder['lines'][number];
  const lines = kinds.map((kind, n): Line => {
    const position = n + 1;
    const l: Line = { ...base.lines[1]!, position, orderLineId: demoOrderLineId(base.id, position) };
    if (kind === 'order') return { ...l, invoicePolicy: 'order', toInvoiceQty: '8.000', toInvoiceLineQty: '8.000' };
    if (kind === 'half') return { ...l, deliveredQty: '4.000', deliveredLineQty: '4.000', toInvoiceQty: '4.000', toInvoiceLineQty: '4.000' };
    if (kind === 'delivery') return l;
    return {
      ...l,
      itemId: null,
      unitId: null,
      description: 'Pose sur chantier',
      qty: '1.000',
      orderedQty: '1.000',
      unitPriceCentimes: 150000,
      htCentimes: 150000,
      vatCentimes: 30000,
      ttcCentimes: 180000,
      invoicePolicy: null,
      deliveredQty: null,
      deliveredLineQty: null,
      toInvoiceQty: '1.000',
      toInvoiceLineQty: '1.000',
    };
  });
  const left = lines.some((l) => Number(l.toInvoiceLineQty) > 0);
  return { ...base, invoiceStatus: left ? 'to_invoice' : 'nothing_to_invoice', lines };
}

type CalRow = OpOutput<typeof ordersCalendar>['rows'][number];

/** orders.calendar: the list's rows of the period (order date), same filter + search condition. */
export function answerOrdersCalendar(all: Row[], q: OpInput<typeof ordersCalendar>): OpOutput<typeof ordersCalendar> {
  const rows: CalRow[] = all
    .filter((r) => r.orderDate >= q.dateFrom && r.orderDate <= q.dateTo && orderMatches(r, q.filters ?? [], q.search))
    .map((r) => ({ id: r.id, date: r.orderDate, number: r.number, displayNumber: r.displayNumber, status: r.status, customerName: r.customerName, ttcCentimes: r.ttcCentimes, invoiceStatus: r.invoiceStatus }));
  return { rows: rows.slice(0, 500), truncated: rows.length > 500 };
}

/**
 * The orders "server" of tests and Playwright: list, aggregate, calendar, get, cancel, close, lock and unlock over one
 * in-memory set (the form orders plus every list row; a list row opens as an order with the demo lines).
 */
/** The in-memory orders of one test / page: shared by the orders server and the V5 invoicing server. */
export interface OrdersState {
  rows: Row[];
  orderOf(id: string): DemoOrder | null;
  /** Replaces an order (form and list row stay equal). */
  put(order: DemoOrder): void;
  /** Every order: the form orders, then the list rows. */
  all(): DemoOrder[];
}

export function ordersState(initial = demoOrders()): OrdersState {
  const rows = initial.map((r) => ({ ...r }));
  const forms = new Map((Object.keys(FORM_ORDERS) as (keyof typeof FORM_ORDERS)[]).map((k) => [FORM_ORDERS[k], demoOrder(k)]));
  const orderOf = (id: string): DemoOrder | null => {
    const f = forms.get(id);
    if (f) return f;
    const r = rows.find((x) => x.id === id);
    if (!r) return null;
    const { activityState: _a, ...row } = r;
    const base = demoOrder('toInvoice');
    // list rows: lines and delivery note as the toInvoice demo, invoice state as the row says
    const invoiced = row.invoiceStatus === 'fully_invoiced';
    const lines = base.lines.map((b) => {
      const l = { ...b, orderLineId: demoOrderLineId(row.id, b.position) };
      return invoiced ? { ...l, invoicedQty: l.toInvoiceQty, invoicedLineQty: l.toInvoiceLineQty, toInvoiceQty: '0.000', toInvoiceLineQty: '0.000' } : l;
    });
    return { ...base, ...row, quoteDisplayNumber: null, lines, deliveries: [{ id: demoDeliveryId(row.id), displayNumber: `BL-2026-${String(row.number).padStart(4, '0')}`, status: 'posted' }] };
  };
  const put = (o: DemoOrder) => {
    forms.set(o.id, o);
    const r = rows.find((x) => x.id === o.id);
    if (r) Object.assign(r, { status: o.status, invoiceStatus: o.invoiceStatus, toInvoiceQty: o.toInvoiceQty, toInvoiceHtCentimes: o.toInvoiceHtCentimes });
  };
  const every = () => [...new Set([...Object.values(FORM_ORDERS), ...rows.map((r) => r.id)])].map((id) => orderOf(id)!);
  return { rows, orderOf, put, all: every };
}

export function ordersServer(all = demoOrders(), state: OrdersState = ordersState(all)): FixtureEntry[] {
  const { rows, orderOf } = state;
  const forms = { set: (_id: string, o: DemoOrder) => state.put(o) };
  const setStatus = (id: string, status: 'closed' | 'cancelled') => {
    const nothing = status === 'cancelled' ? { invoiceStatus: 'nothing_to_invoice' as const, toInvoiceQty: '0.000', toInvoiceHtCentimes: 0 } : {};
    forms.set(id, { ...orderOf(id)!, status, ...nothing });
  };
  const notFound = { status: 404, body: { code: 'not_found' } };
  const moved = { status: 409, body: { code: 'invalid_transition' } };
  const ok = { status: 200, body: { data: { ok: true } } };
  return [
    fixture(ordersList, (q) => answerOrders(rows, q)),
    ordersAggregateFixture(rows),
    fixture(ordersCalendar, (q) => answerOrdersCalendar(rows, q)),
    fixture(ordersGet, (i) => orderOf(i.orderId)),
    {
      op: ordersCancel,
      answer: (input) => {
        const o = orderOf((input as { orderId: string }).orderId);
        if (!o) return notFound;
        if (o.status !== 'open' || o.locked) return moved;
        if (o.deliveries.some((d) => d.status === 'posted') || o.invoices.some((x) => x.status !== 'cancelled')) return { status: 409, body: { code: 'document_linked' } };
        setStatus(o.id, 'cancelled');
        return ok;
      },
    },
    {
      op: ordersClose,
      answer: (input) => {
        const o = orderOf((input as { orderId: string }).orderId);
        if (!o) return notFound;
        if (o.status !== 'open' || o.locked) return moved;
        setStatus(o.id, 'closed');
        return ok;
      },
    },
    {
      op: ordersLock,
      answer: (input) => {
        const o = orderOf((input as { orderId: string }).orderId);
        if (!o) return notFound;
        if (o.status !== 'open' || o.locked) return moved;
        forms.set(o.id, { ...o, locked: true });
        return ok;
      },
    },
    {
      op: ordersUnlock,
      answer: (input) => {
        const o = orderOf((input as { orderId: string }).orderId);
        if (!o) return notFound;
        if (!o.locked) return moved;
        forms.set(o.id, { ...o, locked: false });
        return ok;
      },
    },
  ];
}
