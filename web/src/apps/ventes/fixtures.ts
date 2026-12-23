// Invented quotes for tests and Playwright (no company data). quotes.list is answered the way the API
// does it (filters, search, sort, page, groups with sums); the answer is still checked by the op's
// output schema inside callOp, so it cannot drift from the contract. Test data only: the app never sums.
import {
  itemsList,
  quotesAccept,
  quotesAggregate,
  quotesCalendar,
  quotesCancel,
  quotesConfirm,
  quotesCreate,
  quotesGet,
  quotesList,
  quotesRefuse,
  quotesSend,
  quotesUpdate,
  vatRates,
  type OpInput,
  type OpOutput,
  type z,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { customersServer, demoCustomers } from './clients.fixtures';
import { unitsServer } from './configuration.fixtures';
import { documentTotalsOf, lineAmountOf } from './wholesale/pricing';

type Row = OpOutput<typeof quotesList>['rows'][number];
// (the form part below uses its own Quote / Line types)

const CUSTOMERS = ['Atelier Atlas', 'Menuiserie Bab Doukkala', 'Ferronnerie Zitoune', 'Tapis Ourika', 'Céramique Safi'];
const STATUSES = ['draft', 'sent', 'accepted', 'refused', 'expired'] as const;

/** What the database prints for a quote (0056 app._doc_display_number); fixtures stand in for the server. */
export const demoDisplayNumber = (year: number, n: number) => `DV-${year}-${String(n).padStart(4, '0')}`;

/** The sales order's printed number (BC-YYYY-NNNN), as the database gives it in quotes.get. */
export const demoOrderNumber = (n: number) => `BC-2026-${String(n).padStart(4, '0')}`;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function demoQuotes(count = 95): Row[] {
  return Array.from({ length: count }, (_, i) => {
    const status = STATUSES[i % STATUSES.length]!;
    const ht = 100_000 + ((i * 7919) % 900_000);
    const vat = Math.round(ht * 0.2);
    const day = 1 + (i % 28);
    return {
      id: uuid(1000 + i),
      number: status === 'draft' ? null : 100 + i,
      year: status === 'draft' ? null : 2026,
      displayNumber: status === 'draft' ? null : demoDisplayNumber(2026, 100 + i),
      status,
      quoteDate: status === 'draft' ? null : `2026-10-${String(day).padStart(2, '0')}`,
      validUntil: null,
      customerId: uuid(500 + (i % CUSTOMERS.length)),
      customerName: CUSTOMERS[i % CUSTOMERS.length]!,
      htCentimes: ht,
      vatCentimes: vat,
      ttcCentimes: ht + vat,
      createdAt: `2026-10-${String(day).padStart(2, '0')}T09:${String(i % 60).padStart(2, '0')}:00Z`,
      activityState: demoActivityState(i),
    };
  });
}

/** The server's worst planned activity per row (0057); invented: most quotes have none, a few of each colour. */
export function demoActivityState(i: number): Row['activityState'] {
  if (i % 9 === 4) return 'overdue';
  if (i % 17 === 2) return 'today';
  if (i % 9 === 7) return 'planned';
  return 'none';
}

type Query = OpInput<typeof quotesList>;

/** Number search as ruled in W10c (the server does the same): DV-2026-0211, 2026-211, 211 and 0211 all find quote 211 of 2026. */
export function numberMatches(r: { number: number | null; year: number | null }, text: string): boolean {
  const m = /^(?:DV-)?(?:(\d{4})-)?0*(\d+)$/i.exec(text.trim());
  if (!m || r.number === null) return false;
  return Number(m[2]) === r.number && (m[1] === undefined || Number(m[1]) === r.year);
}

/**
 * The list's filter + search condition, written once for quotes.list, quotes.calendar and quotes.aggregate
 * (as the database's app._quote_list_match, 0057): 'mine' keeps all (one invented user), status filters
 * OR-ed, customer contains (case-insensitive, % and _ literal) or the number rule.
 */
export function quoteMatches(r: Pick<Row, 'status' | 'customerName' | 'number' | 'year'>, filters: readonly string[], search: { field: string; text: string } | null | undefined): boolean {
  const statusFilters = filters.filter((f) => f !== 'mine');
  if (statusFilters.length > 0 && !statusFilters.includes(r.status)) return false;
  if (!search) return true;
  return search.field === 'customer' ? r.customerName.toLowerCase().includes(search.text.toLowerCase()) : numberMatches(r, search.text);
}

export function answerQuotes(all: Row[], q: Partial<Query>): OpOutput<typeof quotesList> {
  let rows = all.filter((r) => quoteMatches(r, q.filters ?? [], q.search));
  const sort = q.sort ?? { field: 'date', dir: 'desc' };
  const key = (r: Row): string | number =>
    sort.field === 'number' ? (r.number ?? -1) : sort.field === 'customer' ? r.customerName : sort.field === 'total' ? r.ttcCentimes : sort.field === 'status' ? r.status : r.createdAt;
  rows = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1));
  const groups =
    q.groupBy == null
      ? []
      : [...new Set(rows.map((r) => (q.groupBy === 'customer' ? r.customerId : r.status)))].map((k) => {
          const inG = rows.filter((r) => (q.groupBy === 'customer' ? r.customerId : r.status) === k);
          return {
            key: k,
            label: q.groupBy === 'customer' ? inG[0]!.customerName : k,
            count: inG.length,
            htCentimes: inG.reduce((n, r) => n + r.htCentimes, 0),
            ttcCentimes: inG.reduce((n, r) => n + r.ttcCentimes, 0),
          };
        });
  // groupKey: one open group (the API filters on the key of the chosen groupBy)
  if (q.groupBy != null && q.groupKey) rows = rows.filter((r) => (q.groupBy === 'customer' ? r.customerId : r.status) === q.groupKey!.value);
  const totals = { count: rows.length, htCentimes: rows.reduce((n, r) => n + r.htCentimes, 0), ttcCentimes: rows.reduce((n, r) => n + r.ttcCentimes, 0) };
  const offset = q.offset ?? 0;
  const limit = q.limit ?? 80;
  return { rows: rows.slice(offset, offset + limit), total: rows.length, groups, totals };
}

export function quotesFixture(all = demoQuotes()): FixtureEntry {
  return fixture(quotesList, (q) => answerQuotes(all, q));
}

// ---- a small stateful sales "server" for the form tests and Playwright -------------------------
// Invented customers, items, units and VAT rates; quotes kept in memory. It plays the database's part
// (numbers, totals) only so the screens can be exercised: the app itself never computes them.

type Quote = NonNullable<OpOutput<typeof quotesGet>>;
type Line = Quote['lines'][number];
type QuoteInputLine = OpInput<typeof quotesCreate>['lines'][number];
export const hasUnitPrice = (l: QuoteInputLine): l is QuoteInputLine & { unitPriceCentimes: number } => l.unitPriceCentimes !== undefined;

export const DEMO_CUSTOMERS = CUSTOMERS.map((name, i) => ({ id: uuid(500 + i), name }));
export const DEMO_ITEMS = [
  { id: uuid(700), code: 'IT-0001', name: 'Table en noyer' },
  { id: uuid(701), code: 'IT-0002', name: 'Chaise paillée' },
  { id: uuid(702), code: 'IT-0003', name: 'Lampe en cuivre' },
];
export const DEMO_UNITS = [
  { id: uuid(800), code: 'Unité', icon: null },
  { id: uuid(801), code: 'm²', icon: null },
];

export function salesServer(seed: Quote[] = [], customerRows = demoCustomers()): { entries: FixtureEntry[]; quotes: Map<string, Quote>; cancelled: Set<string>; customers: ReturnType<typeof customersServer> } {
  const customers = customersServer(customerRows);
  const quotes = new Map(seed.map((q) => [q.id, structuredClone(q)]));
  let next = 900;
  let number = 1000;
  let orders = 200;
  const linesOf = (inputLines: readonly (QuoteInputLine & { unitPriceCentimes: number; quoteLineId?: string | null })[], inclusive: boolean): Line[] => {
    // GA-09 + W3-A4: line amount rounded once (qty x list x (1 - r)), then VAT rounded once per rate.
    const rawAmounts = inputLines.map((l) => lineAmountOf(l.qty, l.unitPriceCentimes, l.listPriceCentimes, l.discountBp));
    const doc = documentTotalsOf(
      inputLines.map((l, i) => ({ amountCentimes: rawAmounts[i]!, vatRateBp: l.vatRateBp })),
      inclusive,
    );
    return inputLines.map((l, i) => {
      const a = doc.lines[i]!;
      const item = DEMO_ITEMS.find((x) => x.id === l.itemId);
      return {
        // a line sent as a new one (null) gets an id, as in the database; one of a seed without ids stays without
        ...(l.quoteLineId === undefined ? {} : { quoteLineId: l.quoteLineId ?? uuid(next++) }),
        position: i + 1,
        itemId: l.itemId ?? null,
        description: l.description ?? item?.name ?? '',
        unitId: l.unitId ?? null,
        qty: l.qty.toFixed(3),
        unitPriceCentimes: l.unitPriceCentimes,
        listPriceCentimes: l.listPriceCentimes ?? null,
        discountBp: l.discountBp ?? null,
        priceRuleId: l.priceRuleId ?? null,
        priceSource: l.priceSource ?? 'manual',
        vatRateBp: l.vatRateBp,
        htCentimes: a.htCentimes,
        vatCentimes: a.vatCentimes,
        ttcCentimes: a.ttcCentimes,
      };
    });
  };
  const withTotals = (q: Quote): Quote => {
    const ht = q.lines.reduce((n, l) => n + l.htCentimes, 0);
    const vat = q.lines.reduce((n, l) => n + l.vatCentimes, 0);
    return { ...q, htCentimes: ht, vatCentimes: vat, ttcCentimes: ht + vat };
  };
  const notFound = { status: 404, body: { code: 'not_found' } };
  const conflict = { status: 409, body: { code: 'invalid_transition' } };
  const decided = { status: 409, body: { code: 'already_decided' } };
  const cancelled = new Set<string>();
  const entries: FixtureEntry[] = [
    fixture(quotesGet, (i) => quotes.get(i.quoteId) ?? null),
    { op: quotesCreate, answer: (input) => {
      const i = input as OpInput<typeof quotesCreate>;
      if (!i.lines.every(hasUnitPrice)) return { status: 400, body: { code: 'price_required' } };
      const c = DEMO_CUSTOMERS.find((x) => x.id === i.customerId)!;
      const id = uuid(next++);
      quotes.set(
        id,
        withTotals({
          id,
          number: null,
          year: null,
          displayNumber: null,
          status: 'draft',
          quoteDate: null,
          validUntil: i.validUntil ?? null,
          customerId: c.id,
          customerName: c.name,
          htCentimes: 0,
          vatCentimes: 0,
          ttcCentimes: 0,
          createdAt: '2026-11-18T09:00:00Z',
          pricesIncludeVat: false,
          projectId: null,
          orderId: null,
          orderDisplayNumber: null,
          cancelledAt: null,
          lines: linesOf(i.lines, false),
        }),
      );
      return { status: 200, body: { data: { id } } };
    } },
    { op: quotesUpdate, answer: (input) => {
      const i = input as z.output<typeof quotesUpdate.input>;
      const q = quotes.get(i.quoteId);
      if (!q) return notFound;
      if (q.status !== 'draft') return conflict;
      // 0620: a line named by its id keeps the stored price when none is sent; an id the quote does not hold is refused
      const stored = (l: { quoteLineId?: string | null | undefined }) => q.lines.find((x) => l.quoteLineId != null && x.quoteLineId === l.quoteLineId);
      if (i.lines?.some((l) => l.quoteLineId != null && !stored(l))) return notFound;
      const lines = i.lines?.map((l) => {
        const s = stored(l);
        return s && !hasUnitPrice(l) ? { ...l, unitPriceCentimes: s.unitPriceCentimes, listPriceCentimes: s.listPriceCentimes, discountBp: s.discountBp, priceRuleId: s.priceRuleId, priceSource: s.priceSource } : l;
      });
      if (lines && !lines.every(hasUnitPrice)) return { status: 400, body: { code: 'price_required' } };
      quotes.set(q.id, withTotals({ ...q, validUntil: i.validUntil ?? null, lines: lines ? linesOf(lines, q.pricesIncludeVat) : q.lines }));
      return { status: 200, body: { data: { ok: true } } };
    } },
    { op: quotesSend, answer: (input) => {
      const q = quotes.get((input as { quoteId: string }).quoteId);
      if (!q) return notFound;
      if (q.status !== 'draft') return conflict;
      const n = ++number;
      quotes.set(q.id, { ...q, status: 'sent', number: n, year: 2026, displayNumber: demoDisplayNumber(2026, n), quoteDate: '2026-11-18' });
      return { status: 200, body: { data: { number: n } } };
    } },
    { op: quotesAccept, answer: (input) => {
      const q = quotes.get((input as { quoteId: string }).quoteId);
      if (!q) return notFound;
      if (q.status !== 'sent') return conflict;
      const orderId = uuid(next++);
      quotes.set(q.id, { ...q, status: 'accepted', orderId, orderDisplayNumber: demoOrderNumber(++orders) });
      return { status: 200, body: { data: { orderId } } };
    } },
    // quotes.confirm / quotes.cancel as on the API branch (W10b-7; pending-ops.ts until it merges)
    { op: quotesConfirm, answer: (input) => {
      const q = quotes.get((input as { quoteId: string }).quoteId);
      if (!q) return notFound;
      if (q.status !== 'draft' && q.status !== 'sent') return decided;
      const numbered = q.status === 'draft' ? { number: ++number, year: 2026, displayNumber: demoDisplayNumber(2026, number), quoteDate: '2026-11-18' } : {};
      const orderId = uuid(next++);
      quotes.set(q.id, { ...q, ...numbered, status: 'accepted', orderId, orderDisplayNumber: demoOrderNumber(++orders) });
      return { status: 200, body: { data: { orderId } } };
    } },
    { op: quotesCancel, answer: (input) => {
      const { quoteId, draftOnly } = input as { quoteId: string; draftOnly?: boolean };
      const q = quotes.get(quoteId);
      if (!q) return notFound;
      if (q.status !== 'draft' && (draftOnly || q.status !== 'sent')) return decided;
      cancelled.add(q.id);
      quotes.set(q.id, { ...q, status: 'cancelled', cancelledAt: '2026-11-18T09:30:00Z' });
      return { status: 200, body: { data: { ok: true } } };
    } },
    { op: quotesRefuse, answer: (input) => {
      const q = quotes.get((input as { quoteId: string }).quoteId);
      if (!q) return notFound;
      if (q.status === 'accepted' || q.status === 'refused' || q.status === 'cancelled') return decided;
      if (q.status !== 'sent') return conflict;
      quotes.set(q.id, { ...q, status: 'refused' });
      return { status: 200, body: { data: { ok: true } } };
    } },
    ...customers.entries,
    fixture(
      itemsList,
      DEMO_ITEMS.map((x) => ({ ...x, photoPath: `file:${uuid(601)}`, baseUnitId: DEMO_UNITS[0]!.id, minQtyBase: null, tracksBatches: false, active: true, qtyBase: '10.000', salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const })),
    ),
    ...unitsServer(DEMO_UNITS).entries,
    fixture(vatRates, [
      { rateBp: 2000, label: null, active: true },
      { rateBp: 1400, label: null, active: true },
      { rateBp: 0, label: 'Exonéré', active: true },
    ]),
  ];
  return { entries, quotes, cancelled, customers };
}

/** These two demo items have no catalogue price. The seller entered both prices on the quote. */
export function demoQuote(status: Quote['status'], id = uuid(950)): Quote {
  const lines: Line[] = [
    { position: 1, itemId: DEMO_ITEMS[0]!.id, description: 'Table en noyer', unitId: DEMO_UNITS[0]!.id, qty: '2.000', priceSource: 'manual', unitPriceCentimes: 450000, listPriceCentimes: 450000, vatRateBp: 2000, htCentimes: 900000, vatCentimes: 180000, ttcCentimes: 1080000 },
    { position: 2, itemId: DEMO_ITEMS[1]!.id, description: 'Chaise paillée', unitId: DEMO_UNITS[0]!.id, qty: '8.000', priceSource: 'manual', unitPriceCentimes: 65000, listPriceCentimes: 65000, vatRateBp: 2000, htCentimes: 520000, vatCentimes: 104000, ttcCentimes: 624000 },
  ];
  const numbered = status !== 'draft';
  return {
    id,
    number: numbered ? 1042 : null,
    year: numbered ? 2026 : null,
    displayNumber: numbered ? demoDisplayNumber(2026, 1042) : null,
    status,
    quoteDate: numbered ? '2026-11-16' : null,
    validUntil: '2026-12-16',
    customerId: DEMO_CUSTOMERS[0]!.id,
    customerName: DEMO_CUSTOMERS[0]!.name,
    htCentimes: 1420000,
    vatCentimes: 284000,
    ttcCentimes: 1704000,
    createdAt: '2026-11-16T10:31:00Z',
    pricesIncludeVat: false,
    projectId: null,
    orderId: status === 'accepted' ? uuid(951) : null,
    orderDisplayNumber: status === 'accepted' ? demoOrderNumber(87) : null,
    cancelledAt: status === 'cancelled' ? '2026-11-17T15:00:00Z' : null,
    lines,
  };
}

// ---- quote aggregates and calendar (W14), answered the way the database does it -----------------
// Test data only: the app never sums. Same rules as api/src/registry/analysis.ts: date = quote date or
// creation date; filters + search as quotes.list (quoteMatches); no status filter = every status but
// cancelled (aggregate only; the calendar shows every status, as the list).

type AggInput = OpInput<typeof quotesAggregate>;

function aggKey(r: Row, dim: string): { key: string; label: string } {
  const d = r.quoteDate ?? r.createdAt.slice(0, 10);
  if (dim === 'status') return { key: r.status, label: r.status };
  if (dim === 'customer') return { key: r.customerId, label: r.customerName };
  if (dim === 'month') return { key: d.slice(0, 7), label: d.slice(0, 7) };
  return { key: d.slice(0, 4), label: d.slice(0, 4) };
}

export function answerAggregate(all: Row[], q: Partial<AggInput>): OpOutput<typeof quotesAggregate> {
  const statuses = (q.filters ?? []).filter((f) => f !== 'mine');
  const rows = all.filter((r) => quoteMatches(r, q.filters ?? [], q.search) && (statuses.length > 0 || r.status !== 'cancelled')).filter((r) => {
    const d = r.quoteDate ?? r.createdAt.slice(0, 10);
    return (!q.dateFrom || d >= q.dateFrom) && (!q.dateTo || d <= q.dateTo);
  });
  const cells = new Map<string, OpOutput<typeof quotesAggregate>['cells'][number]>();
  for (const r of rows) {
    const rk = aggKey(r, q.rows ?? 'month');
    const ck = q.cols ? aggKey(r, q.cols) : null;
    const id = `${rk.key}|${ck?.key ?? ''}`;
    const c = cells.get(id) ?? { rowKey: rk.key, rowLabel: rk.label, colKey: ck?.key ?? null, colLabel: ck?.label ?? null, count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 };
    c.count += 1;
    c.htCentimes += r.htCentimes;
    c.vatCentimes += r.vatCentimes;
    c.ttcCentimes += r.ttcCentimes;
    cells.set(id, c);
  }
  const list = [...cells.values()].sort((a, b) => `${a.rowLabel}|${a.colLabel}`.localeCompare(`${b.rowLabel}|${b.colLabel}`));
  return {
    cells: list,
    truncated: false,
    totals: {
      count: rows.length,
      htCentimes: rows.reduce((n, r) => n + r.htCentimes, 0),
      vatCentimes: rows.reduce((n, r) => n + r.vatCentimes, 0),
      ttcCentimes: rows.reduce((n, r) => n + r.ttcCentimes, 0),
    },
  };
}

export function aggregateFixture(all = demoQuotes()): FixtureEntry {
  return fixture(quotesAggregate, (q) => answerAggregate(all, q));
}

export function calendarFixture(all = demoQuotes()): FixtureEntry {
  return fixture(quotesCalendar, (q) => ({
    rows: all
      .map((r) => ({ r, d: r.quoteDate ?? r.createdAt.slice(0, 10) }))
      .filter(({ r, d }) => d >= q.dateFrom && d <= q.dateTo && quoteMatches(r, q.filters, q.search))
      .map(({ r, d }) => ({ id: r.id, date: d, number: r.number, displayNumber: r.displayNumber, status: r.status, customerName: r.customerName, ttcCentimes: r.ttcCentimes })),
    truncated: false,
  }));
}
