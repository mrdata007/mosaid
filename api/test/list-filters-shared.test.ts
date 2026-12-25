// Plan 4b verdict W12-W14 §5 (a) (b) (c), migration 0057, through the API:
//   (b) quotes.calendar with the same filters / search returns exactly the ids of quotes.list
//   (c) quotes.aggregate / orders.aggregate totals (and the sum of their cells) equal the list totals
//       for the same filters and search (quotes: with no status filter the aggregate leaves cancelled
//       quotes out, the 0049 default, and orders.aggregate cancelled orders, 0058, so the list rows are
//       compared without them)
//   (a) activityState on quotes.list / orders.list rows (none / planned / today / overdue), a role
//       without sales.view refused, and ONE app.record_activity_states call per page whatever the
//       page size (counted with pg_stat_get_xact_function_calls on the op's own registry SQL).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ordersList, quotesList } from '@erp/contract';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbYearMonth, shiftDay, dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let zeta = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

type Totals = { count: number; htCentimes: number; ttcCentimes: number };
type Row = { id: string; status: string; htCentimes: number; ttcCentimes: number; activityState: string };
type Page = { rows: Row[]; total: number; totals: Totals };
type Agg = { cells: { count: number; htCentimes: number; ttcCentimes: number }[]; totals: Totals & { vatCentimes: number }; truncated: boolean };

const LINE = (price: number) => ({ description: 'Pose', qty: 1, unitPriceCentimes: price, vatRateBp: 2000 });
// The database's day and year (set in beforeAll), not the machine clock's.
let todayDay = '';
let year = 0;
const day = (offset: number) => shiftDay(todayDay, offset);
const quotesById: Record<string, string> = {};
const ordersById: Record<string, string> = {};

async function quote(c: InvoicingCo, role: Role, customer: string, price: number, to: 'draft' | 'sent' | 'accepted' | 'cancelled' | 'refused') {
  const k = tok(c, role);
  const { id } = await data<{ id: string }>('quotes.create', k, { customerId: customer, lines: [LINE(price)] });
  if (to === 'draft') return { id, order: null };
  if (to === 'cancelled') {
    await data('quotes.cancel', k, { quoteId: id });
    return { id, order: null };
  }
  await data('quotes.send', k, { quoteId: id });
  if (to === 'refused') await data('quotes.refuse', k, { quoteId: id });
  if (to !== 'accepted') return { id, order: null };
  const { orderId } = await data<{ orderId: string }>('quotes.accept', k, { quoteId: id });
  return { id, order: orderId };
}

async function plan(c: InvoicingCo, type: 'quote' | 'sales_order', id: string, days: number) {
  const todo = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.co.companyId])))[0]!.id;
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.plan_activity($1, $2, $3, 's', '', app.today() + $4::int, $5, $6)`, [type, id, todo, days, c.co.userIds.ventes, randomUUID()]),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  todayDay = await dbTodayAwayFromMidnight(t);
  year = (await dbYearMonth(t)).y;
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  // A second customer in L, approved like the seed one.
  zeta = await t.asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
         VALUES ($1, 'Zeta Menuiserie', 'test/partner.jpg', 'Zeta SARL', '000000000000077', 'Rabat', 1, $2) RETURNING id::text AS id`,
        [L.co.companyId, L.co.userIds.owner],
      )
    )[0]!.id;
    await q(
      `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
       VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
      [L.co.companyId, id, L.co.userIds.owner, L.co.userIds.checker],
    );
    return id;
  });
  const c1 = L.p.customer;
  const plan_: [Role, string, number, 'draft' | 'sent' | 'accepted' | 'cancelled' | 'refused', string][] = [
    ['owner', c1, 1000, 'draft', 'q1'],
    ['owner', c1, 2000, 'sent', 'q2'],
    ['owner', zeta, 3000, 'sent', 'q3'],
    ['owner', zeta, 4000, 'cancelled', 'q4'],
    ['owner', c1, 5000, 'accepted', 'q5'],
    ['ventes', zeta, 6000, 'draft', 'q6'],
    ['ventes', zeta, 7000, 'accepted', 'q7'],
    ['ventes', c1, 8000, 'refused', 'q8'],
    ['owner', zeta, 9000, 'accepted', 'q9'],
  ];
  for (const [role, cust, price, to, name] of plan_) {
    const r = await quote(L, role, cust, price, to);
    quotesById[name] = r.id;
    if (r.order) ordersById[name] = r.order;
  }
  // One cancelled order (q9's).
  await t.asUser(L.as('owner'), (q) => q('SELECT app.cancel_sales_order($1)', [ordersById.q9]));
  // Company B: a quote on a customer also called "Zeta", must never show in L.
  await quote(B, 'owner', B.p.customer, 1111, 'sent');
  // Activities: q2 overdue, q3 today, q5 planned (+ a done-free q1 = none); order of q5 overdue.
  await plan(L, 'quote', quotesById.q2!, -2);
  await plan(L, 'quote', quotesById.q3!, 0);
  await plan(L, 'quote', quotesById.q5!, 4);
  await plan(L, 'sales_order', ordersById.q5!, -1);
  await plan(L, 'sales_order', ordersById.q7!, 0);
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const QUOTE_FILTERS: string[][] = [[], ['mine'], ['sent'], ['mine', 'sent', 'draft'], ['cancelled'], ['accepted', 'refused'], ['mine', 'cancelled']];
const quoteSearches = () => [
  null,
  { field: 'customer', text: 'zeta' },
  { field: 'customer', text: 'ZETA men' },
  { field: 'customer', text: 'nobody-has-this-name' },
  { field: 'number', text: '2' },
  { field: 'number', text: `DV-${year}-0003` },
  { field: 'number', text: `${year}-1` },
];
const STATUSES = new Set(['draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled']);
const ORDER_STATUSES = new Set(['open', 'closed', 'cancelled']);
const sum = (rows: Row[]): Totals => ({
  count: rows.length,
  htCentimes: rows.reduce((s, r) => s + r.htCentimes, 0),
  ttcCentimes: rows.reduce((s, r) => s + r.ttcCentimes, 0),
});

describe('(b) quotes.calendar = quotes.list for the same filters and search', () => {
  it('every filter x search pair gives the same ids (period covers every quote)', async () => {
    const k = tok(L, 'ventes');
    let nonEmpty = 0;
    for (const filters of QUOTE_FILTERS) {
      for (const search of quoteSearches()) {
        const list = await data<Page>('quotes.list', k, { filters, search, limit: 80 });
        const cal = await data<{ rows: { id: string }[]; truncated: boolean }>('quotes.calendar', k, { dateFrom: day(-1), dateTo: day(1), filters, search });
        const label = JSON.stringify({ filters, search });
        expect(cal.truncated, label).toBe(false);
        expect(cal.rows.map((r) => r.id).sort(), label).toEqual(list.rows.map((r) => r.id).sort());
        expect(list.total, label).toBe(list.rows.length);
        if (list.rows.length > 0) nonEmpty++;
      }
    }
    // The matrix is not trivially empty.
    expect(nonEmpty).toBeGreaterThan(20);
  });

  it('spot checks: mine for ventes = its 3 quotes, customer search, number search, other company invisible', async () => {
    const k = tok(L, 'ventes');
    const ids = async (payload: object) =>
      (await data<{ rows: { id: string }[] }>('quotes.calendar', k, { dateFrom: day(-1), dateTo: day(1), ...payload })).rows.map((r) => r.id).sort();
    expect(await ids({ filters: ['mine'] })).toEqual([quotesById.q6, quotesById.q7, quotesById.q8].sort());
    expect(await ids({ search: { field: 'customer', text: 'zeta' } })).toEqual(
      [quotesById.q3, quotesById.q4, quotesById.q6, quotesById.q7, quotesById.q9].sort(),
    );
    expect(await ids({ filters: ['sent'], search: { field: 'customer', text: 'zeta' } })).toEqual([quotesById.q3]);
    expect((await ids({})).length).toBe(9);
  });

  it('limits unchanged: more than 92 days -> 400; a bad filter or search field -> 400; worker -> 403', async () => {
    const k = tok(L, 'ventes');
    expect((await call('quotes.calendar', k, { dateFrom: '2026-01-01', dateTo: '2026-06-01' })).status).toBe(400);
    expect((await call('quotes.calendar', k, { dateFrom: day(0), dateTo: day(0), filters: ['open'] })).status).toBe(400);
    expect((await call('quotes.calendar', k, { dateFrom: day(0), dateTo: day(0), search: { field: 'notes', text: 'x' } })).status).toBe(400);
    expect((await call('quotes.calendar', tok(L, 'worker'), { dateFrom: day(0), dateTo: day(0) })).status).toBe(403);
  });
});

describe('(c) aggregate totals = list totals for the same filters and search', () => {
  it('quotes.aggregate: totals and the sum of the cells follow the list (no status filter -> cancelled left out)', async () => {
    const k = tok(L, 'ventes');
    for (const filters of QUOTE_FILTERS) {
      for (const search of quoteSearches()) {
        const label = JSON.stringify({ filters, search });
        const list = await data<Page>('quotes.list', k, { filters, search, limit: 80 });
        const agg = await data<Agg>('quotes.aggregate', k, { rows: 'status', cols: 'customer', filters, search, dateFrom: day(-1), dateTo: day(1) });
        const statusChosen = filters.some((f) => STATUSES.has(f));
        const expected = statusChosen ? list.totals : sum(list.rows.filter((r) => r.status !== 'cancelled'));
        if (statusChosen) expect(list.totals, label).toEqual(sum(list.rows));
        expect({ count: agg.totals.count, htCentimes: agg.totals.htCentimes, ttcCentimes: agg.totals.ttcCentimes }, label).toEqual(expected);
        const cells = agg.cells.reduce((s, c) => ({ count: s.count + c.count, htCentimes: s.htCentimes + c.htCentimes, ttcCentimes: s.ttcCentimes + c.ttcCentimes }), {
          count: 0,
          htCentimes: 0,
          ttcCentimes: 0,
        });
        expect(cells, label).toEqual(expected);
        // Without a period the totals are the same (every quote is from today).
        const noPeriod = await data<Agg>('quotes.aggregate', k, { rows: 'month', filters, search });
        expect(noPeriod.totals, label).toEqual(agg.totals);
      }
    }
  });

  it('orders.aggregate: totals and cells = orders.list totals for every filter x search pair (no status filter -> cancelled left out, 0058)', async () => {
    const k = tok(L, 'ventes');
    const searches = [null, { field: 'customer', text: 'zeta' }, { field: 'number', text: '1' }, { field: 'number', text: `BC-${year}-0002` }, { field: 'customer', text: 'zz-none' }];
    let nonEmpty = 0;
    for (const filters of [[], ['mine'], ['open'], ['to_invoice'], ['cancelled'], ['mine', 'open'], ['open', 'cancelled', 'to_invoice']]) {
      for (const search of searches) {
        const label = JSON.stringify({ filters, search });
        const list = await data<Page>('orders.list', k, { filters, search, limit: 80 });
        const agg = await data<Agg>('orders.aggregate', k, { rows: 'customer', cols: 'status', filters, search });
        expect(list.totals, label).toEqual(sum(list.rows));
        const statusChosen = filters.some((f) => ORDER_STATUSES.has(f));
        const expected = statusChosen ? list.totals : sum(list.rows.filter((r) => r.status !== 'cancelled'));
        expect({ count: agg.totals.count, htCentimes: agg.totals.htCentimes, ttcCentimes: agg.totals.ttcCentimes }, label).toEqual(expected);
        expect(agg.cells.reduce((s, c) => s + c.count, 0), label).toBe(expected.count);
        if (list.rows.length > 0) nonEmpty++;
      }
    }
    expect(nonEmpty).toBeGreaterThan(10);
  });

  it('aggregates: a bad search field -> 400; worker -> 403', async () => {
    expect((await call('quotes.aggregate', tok(L, 'ventes'), { rows: 'status', search: { field: 'status', text: 'x' } })).status).toBe(400);
    expect((await call('orders.aggregate', tok(L, 'worker'), { rows: 'status', search: { field: 'customer', text: 'x' } })).status).toBe(403);
  });
});

describe('(a) activityState on list rows', () => {
  it('quotes.list: overdue / today / planned / none; orders.list: overdue / today / none', async () => {
    const q = await data<Page>('quotes.list', tok(L, 'ventes'), { limit: 80 });
    const qs = Object.fromEntries(q.rows.map((r) => [r.id, r.activityState]));
    expect(qs[quotesById.q2!]).toBe('overdue');
    expect(qs[quotesById.q3!]).toBe('today');
    expect(qs[quotesById.q5!]).toBe('planned');
    for (const n of ['q1', 'q4', 'q6', 'q7', 'q8', 'q9']) expect(qs[quotesById[n]!], n).toBe('none');
    const o = await data<Page>('orders.list', tok(L, 'ventes'), { limit: 80 });
    const os = Object.fromEntries(o.rows.map((r) => [r.id, r.activityState]));
    expect(os).toEqual({ [ordersById.q5!]: 'overdue', [ordersById.q7!]: 'today', [ordersById.q9!]: 'none' });
    // Company B sees only its own quote, with no clock.
    const b = await data<Page>('quotes.list', tok(B, 'owner'), {});
    expect(b.rows.map((r) => r.activityState)).toEqual(['none']);
  });

  it('a role without sales.view (worker) is refused on both lists', async () => {
    expect((await call('quotes.list', tok(L, 'worker'), {})).status).toBe(403);
    expect((await call('orders.list', tok(L, 'worker'), {})).status).toBe(403);
  });

  it('ONE app.record_activity_states call per page (none for an empty page), whatever the page size (registry SQL, counted by Postgres)', async () => {
    const callsFor = async (name: 'quotes.list' | 'orders.list', input: object) => {
      const e = REGISTRY.get(name)!;
      const parsed = (name === 'quotes.list' ? quotesList : ordersList).input.parse(input);
      return t.asAdmin(async (q) => {
        await q(`SET LOCAL track_functions = 'all'`);
        // Delta inside one transaction (PGlite may keep not-yet-flushed counts across transactions).
        const count = async () =>
          Number(
            (
              await q<{ n: string | number | null }>(
                `SELECT coalesce(pg_stat_get_xact_function_calls('app.record_activity_states(app.chatter_record_type, uuid[])'::regprocedure), 0) AS n`,
              )
            )[0]?.n ?? 0,
          );
        const before = await count();
        await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [
          L.co.userIds.ventes,
          L.co.companyId,
          L.co.deviceId,
        ]);
        await q('SET LOCAL ROLE app_user');
        const rows = await q<{ list: unknown[] | null }>(e.sql, (e.params as (i: unknown) => unknown[])(parsed));
        await q('RESET ROLE');
        return { rows: rows[0]?.list?.length ?? 0, calls: (await count()) - before };
      });
    };
    expect(await callsFor('quotes.list', { limit: 2 })).toEqual({ rows: 2, calls: 1 });
    expect(await callsFor('quotes.list', { limit: 80 })).toEqual({ rows: 9, calls: 1 });
    // An empty page: the join has no outer row, so Postgres never runs the call (at most one per page).
    expect(await callsFor('quotes.list', { offset: 80 })).toEqual({ rows: 0, calls: 0 });
    expect(await callsFor('orders.list', { limit: 80 })).toEqual({ rows: 3, calls: 1 });
  });
});

describe('search text with % and _ matches literally (list, calendar, aggregate: one condition)', () => {
  let C: InvoicingCo;
  const names: Record<string, string> = {};
  beforeAll(async () => {
    // Own company: the counts of the tests above stay as they are.
    C = await seedInvoicing(t, 'Atelier C');
    const customer = async (name: string, ice: string) =>
      t.asAdmin(async (q) => {
        const id = (
          await q<{ id: string }>(
            `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
             VALUES ($1, $2, 'test/partner.jpg', $2, $3, 'Rabat', 1, $4) RETURNING id::text AS id`,
            [C.co.companyId, name, ice, C.co.userIds.owner],
          )
        )[0]!.id;
        await q(
          `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
           VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
          [C.co.companyId, id, C.co.userIds.owner, C.co.userIds.checker],
        );
        return id;
      });
    // Each literal name has a twin that a LIKE wildcard would also match.
    const custs: [string, string][] = [
      ['Bois 100% Atlas', '000000000000081'],
      ['Bois 1000 Atlas', '000000000000082'],
      ['Fer_Forge Nord', '000000000000083'],
      ['Ferxforge Sud', '000000000000084'],
    ];
    for (const [name, ice] of custs) {
      const id = await customer(name, ice);
      names[(await quote(C, 'owner', id, 1500, 'sent')).id] = name;
    }
  });

  const cases: [string, string[]][] = [
    ['100%', ['Bois 100% Atlas']],
    ['%', ['Bois 100% Atlas']],
    ['fer_forge', ['Fer_Forge Nord']],
    ['_', ['Fer_Forge Nord']],
    ['100% atlas', ['Bois 100% Atlas']],
    ['%atlas', []],
  ];

  it.each(cases)('customer search %j finds exactly %j on quotes.list, quotes.calendar and quotes.aggregate', async (text, expected) => {
    const k = tok(C, 'owner');
    const search = { field: 'customer', text };
    const list = await data<Page>('quotes.list', k, { search, limit: 80 });
    expect(list.rows.map((r) => names[r.id]).sort()).toEqual(expected);
    const cal = await data<{ rows: { id: string }[] }>('quotes.calendar', k, { dateFrom: day(-1), dateTo: day(1), search });
    expect(cal.rows.map((r) => names[r.id]).sort()).toEqual(expected);
    const agg = await data<Agg>('quotes.aggregate', k, { rows: 'customer', search });
    expect(agg.totals.count).toBe(expected.length);
    expect(agg.totals.ttcCentimes).toBe(list.totals.ttcCentimes);
  });

  it('orders.aggregate takes the same literal rule (as a LIKE wildcard, "_" would match all 3 orders of L; with no status filter the cancelled one is left out, 0058)', async () => {
    const k = tok(L, 'ventes');
    expect((await data<Agg>('orders.aggregate', k, { rows: 'customer', search: { field: 'customer', text: '_' } })).totals.count).toBe(0);
    expect((await data<Agg>('orders.aggregate', k, { rows: 'customer', search: { field: 'customer', text: '%' } })).totals.count).toBe(0);
    expect((await data<Agg>('orders.aggregate', k, { rows: 'customer', search: null })).totals.count).toBe(2);
    expect((await data<Agg>('orders.aggregate', k, { rows: 'customer', search: null, filters: ['open', 'closed', 'cancelled'] })).totals.count).toBe(3);
  });
});

it('orders: the short way without a filter or a search answers exactly like the shared condition, cancelled orders included in the list only', async () => {
  const k = tok(L, 'owner');
  // Filters that name every status (list) or every live status (aggregate) go through app._order_list_match.
  const all = await data<Page>('orders.list', k, { filters: ['open', 'closed', 'cancelled'] });
  expect(all.rows.map((r) => r.status)).toContain('cancelled');
  expect(await data<Page>('orders.list', k, { filters: [] })).toEqual(all);
  for (const shape of [{ rows: 'month', cols: null }, { rows: 'customer', cols: 'status' }]) {
    const live = await data<Agg>('orders.aggregate', k, { ...shape, filters: ['open', 'closed'], search: null });
    expect(live.totals.count).toBe(all.rows.filter((r) => r.status !== 'cancelled').length);
    expect(await data<Agg>('orders.aggregate', k, { ...shape, filters: [], search: null })).toEqual(live);
    const due = await data<Agg>('orders.aggregate', k, { ...shape, filters: ['open', 'closed', 'to_invoice'], search: null });
    expect(await data<Agg>('orders.aggregate', k, { ...shape, filters: ['to_invoice'], search: null })).toEqual(due);
  }
});

it('orders.list: every combination of filters answers like the shared condition, which is no longer called for each order without a search', async () => {
  const e = REGISTRY.get('orders.list')!;
  /** The list and how often Postgres ran the shared condition for it. */
  const listed = (role: Role, input: object) =>
    t.asAdmin(async (q) => {
      await q(`SET LOCAL track_functions = 'all'`);
      const count = async () =>
        Number((await q<{ n: string | number }>(`SELECT coalesce(pg_stat_get_xact_function_calls(
          'app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text, boolean)'::regprocedure), 0) AS n`))[0]!.n);
      const before = await count();
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [
        L.co.userIds[role], L.co.companyId, L.co.deviceId,
      ]);
      await q('SET LOCAL ROLE app_user');
      const rows = await q(e.sql, (e.params as (i: unknown) => unknown[])(ordersList.input.parse(input)));
      await q('RESET ROLE');
      return { rows, calls: (await count()) - before };
    });
  const names = ['mine', 'open', 'closed', 'cancelled', 'to_invoice'];
  // Every customer here has an "e": with this search nothing is left out and the shared condition decides.
  const search = { field: 'customer', text: 'e' };
  const seen = new Set<string>();
  for (let bits = 0; bits < 2 ** names.length; bits++) {
    const filters = names.filter((_, i) => bits & (1 << i));
    for (const role of ['owner', 'ventes'] as const) {
      const short = await listed(role, { filters });
      const shared = await listed(role, { filters, search });
      expect(short.rows, `${role} ${filters.join('+')}`).toEqual(shared.rows);
      expect(short.calls, `${role} ${filters.join('+')}`).toBe(0);
      expect(shared.calls).toBeGreaterThan(0);
      seen.add(String((short.rows[0] as { total: number }).total));
    }
  }
  // the filters do tell orders apart here
  expect([...seen].sort()).toEqual(['0', '1', '2', '3']);
});
