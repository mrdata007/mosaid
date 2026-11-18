// Invented sales orders for tests and Playwright (no company data). orders.list / orders.aggregate are
// answered the way the API does it (filters mine / status / to_invoice, search, sort, page, groups with
// sums); orders.get gives one order per state. Every answer is still parsed by the op's output schema.
// Test data only: the app never sums.
import { ordersAggregate, ordersGet, ordersList, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { demoActivityState, demoOrderNumber, DEMO_CUSTOMERS, DEMO_ITEMS, DEMO_UNITS } from './fixtures';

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

/** The list's filter + search condition (as app._order_list_match, 0057). */
export function orderMatches(r: Row, filters: readonly string[], search: { field: string; text: string } | null | undefined): boolean {
  const statuses = filters.filter((f) => f === 'open' || f === 'closed' || f === 'cancelled');
  if (statuses.length > 0 && !statuses.includes(r.status)) return false;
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
    const rows = all.filter((r) => orderMatches(r, q.filters, q.search));
    const keyOf = (r: Row, dim: string) =>
      dim === 'status' ? { key: r.status, label: r.status } : dim === 'customer' ? { key: r.customerId, label: r.customerName } : dim === 'month' ? { key: r.orderDate.slice(0, 7), label: r.orderDate.slice(0, 7) } : { key: r.orderDate.slice(0, 4), label: r.orderDate.slice(0, 4) };
    const cells = new Map<string, OpOutput<typeof ordersAggregate>['cells'][number]>();
    for (const r of rows) {
      const rk = keyOf(r, q.rows);
      const ck = q.cols ? keyOf(r, q.cols) : null;
      const id = `${rk.key}|${ck?.key ?? ''}`;
      const c = cells.get(id) ?? { rowKey: rk.key, rowLabel: rk.label, colKey: ck?.key ?? null, colLabel: ck?.label ?? null, count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 };
      c.count += 1;
      c.htCentimes += r.htCentimes;
      c.vatCentimes += r.vatCentimes;
      c.ttcCentimes += r.ttcCentimes;
      cells.set(id, c);
    }
    const sum = (f: 'htCentimes' | 'vatCentimes' | 'ttcCentimes') => rows.reduce((n, r) => n + r[f], 0);
    return { cells: [...cells.values()], truncated: false, totals: { count: rows.length, htCentimes: sum('htCentimes'), vatCentimes: sum('vatCentimes'), ttcCentimes: sum('ttcCentimes') } };
  });
}

/** Orders the form screens open in tests: one per state (invented). */
export const FORM_ORDERS = {
  toInvoice: uuid(3900),
  invoiced: uuid(3901),
  cancelled: uuid(3902),
} as const;

/** One order in the given state: two lines, a delivery note, and an invoice once invoiced. */
export function demoOrder(kind: keyof typeof FORM_ORDERS, row: Row = demoOrders(1)[0]!): DemoOrder {
  const { activityState: _list, ...base } = row;
  const invoiced = kind === 'invoiced';
  const delivered = kind === 'cancelled' ? '0.000' : '2.000';
  const line = (position: number, item: (typeof DEMO_ITEMS)[number], qty: string, price: number) => {
    const ht = Math.round(Number(qty) * price);
    const deliveredQty = position === 1 ? delivered : qty === '8.000' && kind !== 'cancelled' ? qty : '0.000';
    const invoicedQty = invoiced ? qty : '0.000';
    const toInvoiceQty = invoiced || kind === 'cancelled' ? '0.000' : position === 1 ? delivered : '8.000';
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
      orderedQty: qty,
      deliveredQty,
      invoicedQty,
      toInvoiceQty,
      // Line unit = base unit in these fixtures (factor 1): the API's line-unit figures equal the base ones.
      deliveredLineQty: deliveredQty,
      invoicedLineQty: invoicedQty,
      toInvoiceLineQty: toInvoiceQty,
    };
  };
  const lines = [line(1, DEMO_ITEMS[0]!, '2.000', 450000), line(2, DEMO_ITEMS[1]!, '8.000', 65000)];
  return {
    ...base,
    id: FORM_ORDERS[kind],
    number: 87,
    displayNumber: demoOrderNumber(87),
    status: kind === 'cancelled' ? 'cancelled' : 'open',
    customerId: DEMO_CUSTOMERS[0]!.id,
    customerName: DEMO_CUSTOMERS[0]!.name,
    orderDate: '2026-11-16',
    quoteId: uuid(952),
    htCentimes: 1420000,
    vatCentimes: 284000,
    ttcCentimes: 1704000,
    invoiceStatus: invoiced ? 'fully_invoiced' : kind === 'cancelled' ? 'nothing_to_invoice' : 'to_invoice',
    toInvoiceQty: invoiced || kind === 'cancelled' ? '0.000' : '10.000',
    toInvoiceHtCentimes: invoiced || kind === 'cancelled' ? 0 : 1420000,
    quoteDisplayNumber: 'DV-2026-1042',
    projectId: null,
    createdAt: '2026-11-16T10:31:00Z',
    lines,
    deliveries: [{ id: uuid(3950), displayNumber: kind === 'cancelled' ? null : 'BL-2026-0031', status: kind === 'cancelled' ? 'cancelled' : 'posted' }],
    invoices: invoiced ? [{ id: uuid(3960), kind: 'invoice', displayNumber: 'FA-2026-0012', status: 'posted' }] : [],
  };
}

/** orders.get over the three form orders plus every list row (a list row opens as an order with no lines). */
export function ordersGetFixture(all = demoOrders()): FixtureEntry {
  const forms = new Map((Object.keys(FORM_ORDERS) as (keyof typeof FORM_ORDERS)[]).map((k) => [FORM_ORDERS[k], demoOrder(k)]));
  return fixture(ordersGet, (i) => {
    const f = forms.get(i.orderId);
    if (f) return f;
    const r = all.find((x) => x.id === i.orderId);
    if (!r) return null;
    const { activityState: _a, ...row } = r;
    return { ...demoOrder('toInvoice'), ...row, quoteDisplayNumber: null };
  });
}

export function ordersServer(all = demoOrders()): FixtureEntry[] {
  return [ordersFixture(all), ordersAggregateFixture(all), ordersGetFixture(all)];
}
