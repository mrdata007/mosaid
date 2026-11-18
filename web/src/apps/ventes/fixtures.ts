// Invented quotes for tests and Playwright (no company data). quotes.list is answered the way the API
// does it (filters, search, sort, page, groups with sums); the answer is still checked by the op's
// output schema inside callOp, so it cannot drift from the contract. Test data only: the app never sums.
import { quotesList, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';

type Row = OpOutput<typeof quotesList>['rows'][number];

const CUSTOMERS = ['Atelier Atlas', 'Menuiserie Bab Doukkala', 'Ferronnerie Zitoune', 'Tapis Ourika', 'Céramique Safi'];
const STATUSES = ['draft', 'sent', 'accepted', 'refused', 'expired'] as const;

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
      status,
      quoteDate: status === 'draft' ? null : `2026-10-${String(day).padStart(2, '0')}`,
      validUntil: null,
      customerId: uuid(500 + (i % CUSTOMERS.length)),
      customerName: CUSTOMERS[i % CUSTOMERS.length]!,
      htCentimes: ht,
      vatCentimes: vat,
      ttcCentimes: ht + vat,
      createdAt: `2026-10-${String(day).padStart(2, '0')}T09:${String(i % 60).padStart(2, '0')}:00Z`,
    };
  });
}

type Query = OpInput<typeof quotesList>;

export function answerQuotes(all: Row[], q: Partial<Query>): OpOutput<typeof quotesList> {
  const filters = q.filters ?? [];
  const statusFilters = filters.filter((f) => f !== 'mine');
  let rows = all.filter((r) => statusFilters.length === 0 || (statusFilters as string[]).includes(r.status));
  const s = q.search;
  if (s) rows = rows.filter((r) => (s.field === 'customer' ? r.customerName.toLowerCase().includes(s.text.toLowerCase()) : String(r.number) === s.text));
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
