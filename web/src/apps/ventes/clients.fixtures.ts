// Invented customers for tests and Playwright (no company data). customers.list is answered the way the API
// does it (active / archived and companies / individuals pairs, search name / city / ICE, sort, page, groups
// per city); customers.get gives the row + its Checker status; customers.update / customers.create change
// the list in memory (a create or a legal change puts the check back to "waiting", as the database). The
// first five are the quote fixtures' customers (same ids and names; the first one has an address and an
// ICE, catalogue V-03).
import { customersCreate, customersGet, customersUpdate, customersList, fiscalCustomerSet, PHOTO_PLACEHOLDER_WEB, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { partnerMatches, phoneDigits, searchFold } from '../../lib/search-fold';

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
      tradeRegister: i === 0 ? '12345' : null,
      tradeRegisterCity: i === 0 ? 'Marrakech' : null,
      professionalTax: null,
      address: i === 0 ? '12, rue des Artisans, Quartier Industriel' : null,
      city: first ? 'Marrakech' : CITIES[i % CITIES.length]!,
      phone: i % 3 === 0 ? `06 12 34 ${String(10 + (i % 90)).padStart(2, '0')} ${String(i % 100).padStart(2, '0')}` : null,
      isCompany: !person,
      paymentTermsDays: 30,
      active: first || i % 17 !== 9,
      activityState: i % 9 === 4 ? 'overdue' : i % 17 === 2 ? 'today' : i % 9 === 7 ? 'planned' : 'none',
      // counts as the API gives them to a caller with sales.view (orders not cancelled, posted invoices)
      salesCount: i % 4 === 0 ? 1 + (i % 7) : 0,
      invoiceCount: i % 4 === 0 ? i % 3 : 0,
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
    // as the server (0721): accents and case ignored; 'all' = name, legal name, city, ICE or phone
    const t = searchFold(s.text);
    rows = rows.filter((c) =>
      s.field === 'all' ? partnerMatches(c, s.text)
      : s.field === 'name' ? searchFold(c.name).includes(t)
      : s.field === 'city' ? searchFold(c.city).includes(t)
      : s.field === 'phone' ? phoneDigits(s.text) !== '' && phoneDigits(c.phone).includes(phoneDigits(s.text))
      : c.ice === s.text);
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

type CheckState = NonNullable<OpOutput<typeof customersGet>>['checkStatus'];

const LEGAL_KEYS = ['legalName', 'ice', 'taxId', 'tradeRegister', 'tradeRegisterCity', 'professionalTax', 'address', 'city', 'isCompany'];

/**
 * customers.list / get / update / create over one in-memory list; `updates` and `creates` record what the
 * web sent. Checker status: the first customer approved, every 6th waiting, the rest never checked.
 */
export function customersServer(all = demoCustomers()): { entries: FixtureEntry[]; customers: DemoCustomer[]; updates: unknown[]; creates: unknown[] } {
  const customers = all.map((c) => ({ ...c }));
  const checks = new Map<string, CheckState>(customers.map((c, i) => [c.id, i === 0 ? 'approved' : i % 6 === 5 ? 'waiting' : 'none']));
  const fiscal = new Map<string, Omit<OpInput<typeof fiscalCustomerSet>, 'id'>>();
  const updates: unknown[] = [];
  const creates: unknown[] = [];
  let next = 0;
  const entries: FixtureEntry[] = [
    fixture(customersList, (q) => answerCustomers(customers, q)),
    fixture(customersGet, (i) => {
      const c = customers.find((x) => x.id === i.customerId);
      return c ? { ...c, checkStatus: checks.get(c.id) ?? 'none', ...(i.withFiscal ? { fiscal: fiscal.get(c.id) ?? { kind: 'PRIVATE_ASSUJETTI' as const, publicProcurement: true, turnoverCentimes: null } } : {}) } : null;
    }),
    { op: fiscalCustomerSet, answer: (raw) => {
      const { id, ...terms } = raw as OpInput<typeof fiscalCustomerSet>;
      fiscal.set(id, terms);
      return { status: 200, body: { data: { ok: true } } };
    } },
    {
      op: customersUpdate,
      answer: (input) => {
        const i = input as { customerId: string; fields: Partial<DemoCustomer> };
        const c = customers.find((x) => x.id === i.customerId);
        if (!c) return { status: 404, body: { code: 'not_found' } };
        updates.push(i);
        Object.assign(c, i.fields);
        if (Object.keys(i.fields).some((k) => LEGAL_KEYS.includes(k))) checks.set(c.id, 'waiting');
        return { status: 200, body: { data: { ok: true } } };
      },
    },
    {
      op: customersCreate,
      answer: (input) => {
        const i = input as OpInput<typeof customersCreate>;
        creates.push(i);
        const id = uuid(900 + next++);
        const legal = i.legal ?? {};
        customers.push({
          id,
          name: i.name,
          photoPath: i.photoPath ?? PHOTO_PLACEHOLDER_WEB,
          legalName: legal.legalName ?? null,
          ice: legal.ice ?? null,
          taxId: legal.taxId ?? null,
          tradeRegister: legal.tradeRegister ?? null,
          tradeRegisterCity: legal.tradeRegisterCity ?? null,
          professionalTax: legal.professionalTax ?? null,
          address: legal.address ?? null,
          city: legal.city ?? null,
          phone: legal.phone ?? null,
          isCompany: legal.isCompany ?? true,
          paymentTermsDays: legal.paymentTermsDays ?? null,
          active: true,
          activityState: 'none',
          salesCount: 0,
          invoiceCount: 0,
        });
        checks.set(id, 'waiting');
        return { status: 200, body: { data: { id } } };
      },
    },
  ];
  return { entries, customers, updates, creates };
}
