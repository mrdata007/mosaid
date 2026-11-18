// Invented customers for tests and Playwright (no company data). customers.list is answered the way the API
// does it (active / archived and companies / individuals pairs, search name / city / ICE, sort, page, groups
// per city) and customers.update changes the row in memory. The first five are the quote fixtures' customers
// (same ids and names; the first one has an address and an ICE, catalogue V-03).
import { customersList, customersUpdate, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';

export type DemoCustomer = OpOutput<typeof customersList>['rows'][number];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FIRST = ['Atelier Atlas', 'Menuiserie Bab Doukkala', 'Ferronnerie Zitoune', 'Tapis Ourika', 'Céramique Safi'];
const TRADES = ['Atelier', 'Menuiserie', 'Ferronnerie', 'Poterie', 'Tissage', 'Dinanderie', 'Zellige', 'Maroquinerie'];
const PLACES = ['Agdal', 'Medina', 'Gueliz', 'Sidi Ghanem', 'Hivernage', 'Daoudiate', 'Massira', 'Semlalia'];
const PEOPLE = ['Karim B.', 'Nadia E.', 'Youssef A.', 'Salma R.', 'Omar T.', 'Leila M.'];
const CITIES = ['Marrakech', 'Agadir', 'Fès', 'Casablanca', 'Rabat', null];

export function demoCustomers(count = 40): DemoCustomer[] {
  return Array.from({ length: count }, (_, i) => {
    const first = i < FIRST.length;
    const person = !first && i % 5 === 3;
    return {
      id: uuid(500 + i),
      name: first ? FIRST[i]! : person ? `${PEOPLE[i % PEOPLE.length]} (${i})` : `${TRADES[i % TRADES.length]} ${PLACES[(i * 3) % PLACES.length]} ${i}`,
      photoPath: `file:${uuid(600)}`,
      legalName: i === 0 ? 'Atelier Atlas SARL' : null,
      ice: i === 0 ? '001122334000055' : null,
      taxId: null,
      address: i === 0 ? '12, rue des Artisans, Quartier Industriel' : null,
      city: first ? 'Marrakech' : CITIES[i % CITIES.length]!,
      phone: i % 3 === 0 ? `06 12 34 ${String(10 + (i % 90)).padStart(2, '0')} ${String(i % 100).padStart(2, '0')}` : null,
      isCompany: !person,
      paymentTermsDays: 30,
      active: first || i % 17 !== 9,
      // Required since verdict V4 Brief A (values to be wired in Brief B).
      activityState: 'none',
      salesCount: null,
      invoiceCount: null,
    };
  });
}

type Query = OpInput<typeof customersList>;

export function answerCustomers(all: DemoCustomer[], q: Partial<Query>): OpOutput<typeof customersList> {
  const f = q.filters ?? [];
  const has = (x: string) => f.includes(x as never);
  let rows = all.filter(
    (c) =>
      (!(has('active') || has('archived')) || (has('active') && c.active) || (has('archived') && !c.active)) &&
      (!(has('companies') || has('individuals')) || (has('companies') && c.isCompany) || (has('individuals') && !c.isCompany)),
  );
  const s = q.search;
  if (s) {
    const t = s.text.toLowerCase();
    rows = rows.filter((c) => (s.field === 'name' ? c.name.toLowerCase().includes(t) : s.field === 'city' ? (c.city ?? '').toLowerCase().includes(t) : c.ice === s.text));
  }
  const sort = q.sort ?? { field: 'name', dir: 'asc' };
  const key = (c: DemoCustomer) => (sort.field === 'city' ? (c.city ?? '').toLowerCase() : sort.field === 'created' ? c.id : c.name.toLowerCase());
  rows = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (sort.dir === 'asc' ? 1 : -1));
  const groups =
    q.groupBy === 'city'
      ? [...new Set(rows.map((c) => c.city))].sort().map((k) => ({ key: k, label: k, count: rows.filter((c) => c.city === k).length, htCentimes: null, ttcCentimes: null }))
      : [];
  if (q.groupBy === 'city' && q.groupKey) rows = rows.filter((c) => c.city === q.groupKey!.value);
  const offset = q.offset ?? 0;
  const limit = q.limit ?? 80;
  return { rows: rows.slice(offset, offset + limit), total: rows.length, groups, totals: { count: rows.length, htCentimes: null, ttcCentimes: null } };
}

/** customers.list + customers.update over one in-memory list; `updates` records what the web sent. */
export function customersServer(all = demoCustomers()): { entries: FixtureEntry[]; customers: DemoCustomer[]; updates: unknown[] } {
  const customers = all.map((c) => ({ ...c }));
  const updates: unknown[] = [];
  const entries: FixtureEntry[] = [
    fixture(customersList, (q) => answerCustomers(customers, q)),
    {
      op: customersUpdate,
      answer: (input) => {
        const i = input as { customerId: string; fields: Partial<DemoCustomer> };
        const c = customers.find((x) => x.id === i.customerId);
        if (!c) return { status: 404, body: { code: 'not_found' } };
        updates.push(i);
        Object.assign(c, i.fields);
        return { status: 200, body: { data: { ok: true } } };
      },
    },
  ];
  return { entries, customers, updates };
}
