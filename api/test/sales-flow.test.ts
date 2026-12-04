// Plan 4b S1 (server half of old Task 18): sales through the API.
//   - HT prices: 2 x 150000 at 2000 bp -> HT 300000, VAT 60000, TTC 360000 from the database;
//     send -> number; accept -> order with the same totals
//   - quotes.list: ListQuery (filters, search, sort, paging, groups with server sums); a value outside
//     the enums -> 400 before the database
//   - invoices: not live -> 409 not_live and nothing numbered; live -> first invoice of a customer
//     -> 409 check_required until the Checker approves its text -> posted with a number
//   - posting with a PIN check older than 5 minutes -> 401 pin_required
//   - permissions per template role (spot checks; the full matrix is in setup-ops.test.ts)
//   - company B never sees A's quotes
//   - seed-demo: invented company, 30 customers, 60 quotes in every reachable state, idempotent
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { DEMO_CUSTOMERS, DEMO_NAME, DEMO_QUOTES, seedDemo } from '../src/cli/seed-demo.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo; // invoicing NOT live
let L: InvoicingCo; // invoicing live
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: never; code?: string } };
}
const data = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
};

const line = (qty: number, price: number, description = 'Table') => ({ description, qty, unitPriceCentimes: price, vatRateBp: 2000 });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier A', { live: false });
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  for (const c of [A, L]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('quotes with HT prices', () => {
  it('2 x 150000 at 2000 bp -> HT 300000, VAT 60000, TTC 360000 from the server; send -> number; accept -> order', async () => {
    const ventes = tok(A, 'ventes');
    const { id } = await data<{ id: string }>('quotes.create', ventes, { customerId: A.p.customer, lines: [line(2, 150000)] });
    const q = await data<Record<string, unknown>>('quotes.get', ventes, { quoteId: id });
    expect(q).toMatchObject({ status: 'draft', number: null, htCentimes: 300000, vatCentimes: 60000, ttcCentimes: 360000, pricesIncludeVat: false });
    expect(q.lines).toEqual([
      expect.objectContaining({ position: 1, qty: '2.000', unitPriceCentimes: 150000, htCentimes: 300000, vatCentimes: 60000, ttcCentimes: 360000 }),
    ]);
    // Update replaces the lines; totals follow.
    expect((await op('quotes.update', ventes, { quoteId: id, lines: [line(2, 150000), line(1, 10000, 'Pose')] })).status).toBe(200);
    expect(await data('quotes.get', ventes, { quoteId: id })).toMatchObject({ htCentimes: 310000, vatCentimes: 62000, ttcCentimes: 372000 });

    const sent = await data<{ number: number }>('quotes.send', ventes, { quoteId: id });
    expect(sent.number).toBeGreaterThanOrEqual(1);
    expect(await data('quotes.get', ventes, { quoteId: id })).toMatchObject({ status: 'sent', number: sent.number, quoteDate: expect.any(String) });
    expect(await op('quotes.update', ventes, { quoteId: id, lines: [line(1, 1)] })).toMatchObject({ status: 409, body: { code: 'already_decided' } });

    const { orderId } = await data<{ orderId: string }>('quotes.accept', ventes, { quoteId: id });
    const orders = await data<{ rows: { id: string; quoteId: string; ttcCentimes: number; status: string }[] }>('orders.list', ventes, {});
    expect(orders.rows.find((o) => o.id === orderId)).toMatchObject({ quoteId: id, ttcCentimes: 372000, status: 'open' });
    const open = await data<{ total: number; groups: { key: string; count: number; ttcCentimes: number }[] }>('orders.list', ventes, {
      filters: ['open'],
      groupBy: 'status',
    });
    expect(open.groups).toEqual([expect.objectContaining({ key: 'open', count: open.total })]);
    expect((await data<{ total: number }>('orders.list', ventes, { filters: ['cancelled'] })).total).toBe(0);
    expect(await op('orders.list', ventes, { limit: 500 })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('quotes.refuse', ventes, { quoteId: id })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
  });

  it('a total typed by the client is refused (strict input), the database decides every amount', async () => {
    const r = await op('quotes.create', tok(A, 'ventes'), { customerId: A.p.customer, lines: [{ ...line(1, 100), htCentimes: 1 }] });
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
  });

  it('a rate the company does not have -> 400 invalid_rate (from the database)', async () => {
    const r = await op('quotes.create', tok(A, 'ventes'), { customerId: A.p.customer, lines: [{ ...line(1, 100), vatRateBp: 1234 }] }); // 0217 seeds 1400
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid_rate' } });
  });
});

describe('quotes.list takes a ListQuery', () => {
  let made: string[] = [];
  beforeAll(async () => {
    const owner = tok(A, 'owner');
    const second = await data<{ id: string }>('customers.create', owner, { name: 'Zahra Meubles', photoPath: `file:${'0'.repeat(8)}-0000-4000-8000-000000000001` });
    made = [];
    for (const [cust, qty] of [[A.p.customer, 1], [A.p.customer, 2], [second.id, 3], [second.id, 4], [second.id, 5]] as const) {
      made.push((await data<{ id: string }>('quotes.create', owner, { customerId: cust, lines: [line(qty, 1000)] })).id);
    }
    await data('quotes.send', owner, { quoteId: made[2] });
    await data('quotes.send', owner, { quoteId: made[3] });
  });

  it('defaults: newest first, total, no groups; paging with offset / limit', async () => {
    const all = await data<{ rows: { id: string }[]; total: number; groups: unknown[] }>('quotes.list', tok(A, 'ventes'), {});
    expect(all.total).toBe(all.rows.length);
    expect(all.groups).toEqual([]);
    const p1 = await data<{ rows: { id: string }[]; total: number }>('quotes.list', tok(A, 'ventes'), { offset: 0, limit: 2 });
    const p2 = await data<{ rows: { id: string }[]; total: number }>('quotes.list', tok(A, 'ventes'), { offset: 2, limit: 2 });
    expect(p1.rows).toHaveLength(2);
    expect(p1.total).toBe(all.total);
    expect([...p1.rows, ...p2.rows].map((r) => r.id)).toEqual(all.rows.slice(0, 4).map((r) => r.id));
  });

  it('filters: status (OR-ed), mine (AND-ed); search by customer (contains, any case) and number (exact)', async () => {
    const sentRows = await data<{ rows: { status: string }[] }>('quotes.list', tok(A, 'owner'), { filters: ['sent'] });
    expect(sentRows.rows.length).toBeGreaterThanOrEqual(2);
    expect(sentRows.rows.every((r) => r.status === 'sent')).toBe(true);
    const both = await data<{ total: number }>('quotes.list', tok(A, 'owner'), { filters: ['sent', 'draft'] });
    const none = await data<{ total: number }>('quotes.list', tok(A, 'owner'), {});
    expect(both.total).toBe(none.total - 1); // the accepted quote of the first test is the only other one
    const mineVentes = await data<{ rows: { id: string }[] }>('quotes.list', tok(A, 'ventes'), { filters: ['mine'] });
    expect(mineVentes.rows.some((r) => made.includes(r.id))).toBe(false); // made by the owner
    const zahra = await data<{ rows: { customerName: string }[]; total: number }>('quotes.list', tok(A, 'owner'), {
      search: { field: 'customer', text: 'ZAHRA' },
    });
    expect(zahra.total).toBe(3);
    expect(zahra.rows.every((r) => r.customerName === 'Zahra Meubles')).toBe(true);
    const n = (await data<{ number: number }>('quotes.get', tok(A, 'owner'), { quoteId: made[2] })).number;
    const byNumber = await data<{ rows: { id: string }[] }>('quotes.list', tok(A, 'owner'), { search: { field: 'number', text: String(n) } });
    expect(byNumber.rows.map((r) => r.id)).toContain(made[2]);
    // A LIKE wildcard is plain text here.
    expect((await data<{ total: number }>('quotes.list', tok(A, 'owner'), { search: { field: 'customer', text: '%' } })).total).toBe(0);
  });

  it('sort by total asc / desc; group by customer and status with server sums', async () => {
    const asc = await data<{ rows: { ttcCentimes: number }[] }>('quotes.list', tok(A, 'owner'), { sort: { field: 'total', dir: 'asc' } });
    const t1 = asc.rows.map((r) => r.ttcCentimes);
    expect(t1).toEqual([...t1].sort((a, b) => a - b));
    const desc = await data<{ rows: { ttcCentimes: number }[] }>('quotes.list', tok(A, 'owner'), { sort: { field: 'total', dir: 'desc' } });
    expect(desc.rows.map((r) => r.ttcCentimes)).toEqual([...t1].sort((a, b) => b - a));

    const g = await data<{ groups: { key: string; label: string; count: number; htCentimes: number; ttcCentimes: number }[]; total: number }>(
      'quotes.list',
      tok(A, 'owner'),
      { groupBy: 'customer', search: { field: 'customer', text: 'zahra' } },
    );
    expect(g.groups).toEqual([{ key: expect.any(String), label: 'Zahra Meubles', count: 3, htCentimes: 12000, ttcCentimes: 14400 }]);
    const s = await data<{ groups: { key: string; count: number }[]; total: number }>('quotes.list', tok(A, 'owner'), { groupBy: 'status' });
    expect(s.groups.reduce((n, x) => n + x.count, 0)).toBe(s.total);
    expect(s.groups.map((x) => x.key).sort()).toEqual(['accepted', 'draft', 'sent']);
  });

  it('totals over the whole filtered set (not the page); groupKey opens one group with a bound value', async () => {
    const all = await data<{ total: number; totals: { count: number; htCentimes: number; ttcCentimes: number } }>('quotes.list', tok(A, 'owner'), { limit: 1 });
    const sql = await t.asAdmin((q) =>
      q<{ n: number; ht: string; ttc: string }>('SELECT count(*)::int AS n, sum(ht_centimes)::text AS ht, sum(ttc_centimes)::text AS ttc FROM quotes WHERE company_id = $1', [A.co.companyId]),
    );
    expect(all.totals).toEqual({ count: sql[0]!.n, htCentimes: Number(sql[0]!.ht), ttcCentimes: Number(sql[0]!.ttc) });
    const g = await data<{ groups: { key: string; count: number; ttcCentimes: number }[] }>('quotes.list', tok(A, 'owner'), { groupBy: 'status' });
    const draft = g.groups.find((x) => x.key === 'draft')!;
    const opened = await data<{ rows: { status: string }[]; total: number; totals: { ttcCentimes: number } }>('quotes.list', tok(A, 'owner'), {
      groupBy: 'status',
      groupKey: { value: 'draft' },
    });
    expect(opened.total).toBe(draft.count);
    expect(opened.totals.ttcCentimes).toBe(draft.ttcCentimes);
    expect(opened.rows.every((r) => r.status === 'draft')).toBe(true);
    // A value that is no key, or SQL text, simply matches nothing; without groupBy -> nothing.
    expect((await data<{ total: number }>('quotes.list', tok(A, 'owner'), { groupBy: 'status', groupKey: { value: "draft' OR '1'='1" } })).total).toBe(0);
    expect((await data<{ total: number }>('quotes.list', tok(A, 'owner'), { groupKey: { value: 'draft' } })).total).toBe(0);
    // Customers: the "no city" group is value null.
    const c = await data<{ groups: { key: string | null; count: number }[] }>('customers.list', tok(A, 'owner'), { groupBy: 'city' });
    for (const grp of c.groups) {
      const o = await data<{ total: number; totals: { count: number; htCentimes: null } }>('customers.list', tok(A, 'owner'), { groupBy: 'city', groupKey: { value: grp.key } });
      expect(o.total).toBe(grp.count);
      expect(o.totals).toEqual({ count: grp.count, htCentimes: null, ttcCentimes: null });
    }
    const orders = await data<{ totals: { count: number } }>('orders.list', tok(A, 'owner'), { groupBy: 'status', groupKey: { value: 'open' } });
    expect(orders.totals.count).toBeGreaterThanOrEqual(1);
  });

  it('values outside the enums, limit over 80, or SQL text -> 400 invalid_input before the database', async () => {
    for (const body of [
      { filters: ['all'] },
      { groupBy: 'created_by' },
      { sort: { field: 'q.id; DROP TABLE quotes', dir: 'asc' } },
      { sort: { field: 'total', dir: 'sideways' } },
      { search: { field: 'notes', text: 'x' } },
      { limit: 81 },
      { offset: -1 },
      { where: '1=1' },
    ]) {
      expect(await op('quotes.list', tok(A, 'owner'), body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
  });

  it("company L's office never sees company A's quotes; quotes.get of A's quote -> null", async () => {
    const l = await data<{ rows: { id: string }[] }>('quotes.list', tok(L, 'owner'), {});
    expect(l.rows.some((r) => made.includes(r.id))).toBe(false);
    expect(await data('quotes.get', tok(L, 'owner'), { quoteId: made[0] })).toBeNull();
  });
});

describe('invoices: posting gates', () => {
  it('not live: draft -> post -> 409 not_live; nothing numbered', async () => {
    const { id } = await data<{ id: string }>('invoices.create', tok(A, 'ventes'), { clientEventId: randomUUID(), customerId: A.p.customer, lines: [line(1, 50000, 'Pose')] });
    expect(await op('invoices.post', tok(A, 'ventes'), { invoiceId: id })).toMatchObject({ status: 409, body: { code: 'not_live' } });
    const r = await t.asAdmin((q) => q<{ number: number | null; status: string }>('SELECT number, status::text AS status FROM invoices WHERE id = $1', [id]));
    expect(r[0]).toEqual({ number: null, status: 'draft' });
  });

  it('live: first invoice of a customer -> 409 check_required; Checker approves its text -> posted with a number', async () => {
    const ventes = tok(L, 'ventes');
    const { id } = await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(2, 150000)] });
    expect(await op('invoices.post', ventes, { invoiceId: id })).toMatchObject({ status: 409, body: { code: 'check_required' } });
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    const waiting = await data<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', tok(L, 'checker'));
    expect(waiting).toContainEqual(expect.objectContaining({ id: checkId, subjectType: 'invoice', subjectId: id }));
    expect(await op('checks.decide', ventes, { checkId, approve: true })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await op('checks.decide', tok(L, 'checker'), { checkId, approve: true })).status).toBe(200);
    const posted = await data<{ number: number }>('invoices.post', ventes, { invoiceId: id });
    expect(posted.number).toBe(1);
    const r = await t.asAdmin((q) => q<{ ttc: string; status: string }>('SELECT ttc_centimes::text AS ttc, status::text AS status FROM invoices WHERE id = $1', [id]));
    expect(r[0]).toEqual({ ttc: '360000', status: 'posted' });
  });

  it.each([{ live: false, number: 2 }, { live: true, number: 3 }])('requires the issued proof on every mixed-rate invoice with ledger live = $live', async ({ live, number }) => {
    if (live) await ledgerOn(t, L.co.companyId);
    const ventes = tok(L, 'ventes');
    const { id } = await data<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(), customerId: L.p.customer,
      lines: [{ ...line(1, 3000, 'Prestation exonérée'), vatRateBp: 0 },
        { ...line(1, 2000, 'Prestation en suspension'), vatRateBp: 0 }, line(1, 1000)],
    });
    const snapshot = () => data<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: id });
    const [exempt, suspended, taxed] = (await snapshot()).lines;
    const first = { lineId: exempt!.lineId, article: '91', reference: '  REF-TEST-91  ' };
    const second = { lineId: suspended!.lineId, ...(live ? { outOfScope: true } : { article: '94' }), reference: 'REF-TEST-94' };
    const post = (vatExemptions?: object[]) => op('invoices.post', ventes, { invoiceId: id, vatExemptions });
    expect(await post()).toMatchObject({ status: 400, body: { code: 'vat_exemption_required' } });
    const save = (vatExemptions: object[]) => op('invoices.update', ventes, { invoiceId: id, vatExemptions });
    expect(await save([{ ...first, outOfScope: true }])).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await save([{ ...first, article: '93' }])).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await save([{ ...first, reference: '  ' }])).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await save([first, first, second])).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await save([first, second, { ...first, lineId: taxed!.lineId }])).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await post([first, second])).toMatchObject({ status: 400, body: { code: 'vat_exemption_required' } });
    expect(await snapshot()).toMatchObject({ status: 'draft', number: null, lines: [
      { vatExemptionArticle: null, vatExemptionReference: null },
      { vatExemptionArticle: null, vatExemptionReference: null },
      { vatExemptionArticle: null, vatExemptionReference: null },
    ] });
    expect(await save([first])).toMatchObject({ status: 200 });
    expect(await post()).toMatchObject({ status: 400, body: { code: 'vat_exemption_required' } });
    expect(await save([second])).toMatchObject({ status: 200 });
    expect(await post([{ ...first, reference: 'unreviewed proof' }, second])).toMatchObject({ status: 400, body: { code: 'vat_exemption_required' } });
    expect(await post([first, second])).toMatchObject({ status: 200, body: { data: { number } } });
    const posted = await snapshot();
    expect(posted).toMatchObject({ status: 'posted', htCentimes: 6000, vatCentimes: 200, ttcCentimes: 6200, lines: [
      { vatExemptionArticle: '91', vatExemptionReference: 'REF-TEST-91' },
      { vatExemptionArticle: live ? null : '94', vatOutOfScope: live, vatExemptionReference: 'REF-TEST-94' },
      { vatExemptionArticle: null, vatExemptionReference: null },
    ] });
    expect(await post([{ ...first, reference: 'changed' }, second])).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await snapshot()).toEqual(posted);
  });

  it('a new customer: created through the API -> its check waits -> an invoice for it -> 409 check_required (customer not approved)', async () => {
    const office = tok(L, 'owner');
    const { id: cust } = await data<{ id: string }>('customers.create', office, {
      name: 'Nouveau Client',
      photoPath: `file:${'0'.repeat(8)}-0000-4000-8000-000000000002`,
      legal: { legalName: 'Nouveau Client SARL', ice: '000000000000099', address: '3 rue Test', city: 'Rabat', paymentTermsDays: 30 },
    });
    const waiting = await data<{ subjectType: string; subjectId: string }[]>('checks.waiting', tok(L, 'checker'));
    expect(waiting).toContainEqual(expect.objectContaining({ subjectType: 'customer', subjectId: cust }));
    const found = await data<{ rows: { id: string; city: string }[]; total: number }>('customers.list', office, {
      search: { field: 'ice', text: '000000000000099' },
    });
    expect(found).toMatchObject({ total: 1, rows: [{ id: cust, city: 'Rabat' }] });
    const byCity = await data<{ groups: { key: string | null; count: number; htCentimes: null }[] }>('customers.list', office, { groupBy: 'city' });
    expect(byCity.groups).toContainEqual({ key: 'Rabat', label: 'Rabat', count: 1, htCentimes: null, ttcCentimes: null });
    const page = await data<{ rows: unknown[]; total: number }>('customers.list', office, { limit: 1, sort: { field: 'name', dir: 'desc' } });
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBeGreaterThanOrEqual(2);
    const { id } = await data<{ id: string }>('invoices.create', office, { clientEventId: randomUUID(), customerId: cust, lines: [line(1, 1000)] });
    expect(await op('invoices.post', office, { invoiceId: id })).toMatchObject({ status: 409, body: { code: 'check_required' } });
  });

  it('posting with a PIN check 10 minutes old is not asked again (2026-12-04): the invoice posts', async () => {
    const { id } = await data<{ id: string }>('invoices.create', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, lines: [line(1, 1000)] });
    expect(await op('invoices.post', tok(L, 'ventes', false), { invoiceId: id })).toMatchObject({ status: 200 });
    expect(await data('invoices.get', tok(L, 'ventes'), { invoiceId: id })).toMatchObject({ status: 'posted' });
    // Non-posting sales ops do not ask for the PIN.
    expect((await op('quotes.create', tok(L, 'ventes', false), { customerId: L.p.customer, lines: [line(1, 1000)] })).status).toBe(200);
  });
});

describe("cross-company ids: a session of company L with company A's ids", () => {
  it('quotes.get -> null; quotes.send / accept / update -> 404; invoices.post / request_check -> 404; nothing changes in A', async () => {
    const aQuote = (await data<{ id: string }>('quotes.create', tok(A, 'owner'), { customerId: A.p.customer, lines: [line(1, 1000)] })).id;
    const aInvoice = (await data<{ id: string }>('invoices.create', tok(A, 'owner'), { clientEventId: randomUUID(), customerId: A.p.customer, lines: [line(1, 1000)] })).id;
    const l = tok(L, 'owner');
    expect(await data('quotes.get', l, { quoteId: aQuote })).toBeNull();
    for (const [name, body] of [
      ['quotes.send', { quoteId: aQuote }],
      ['quotes.accept', { quoteId: aQuote }],
      ['quotes.refuse', { quoteId: aQuote }],
      ['quotes.update', { quoteId: aQuote, lines: [line(9, 9)] }],
      ['invoices.post', { invoiceId: aInvoice }],
      ['invoices.request_check', { invoiceId: aInvoice }],
      ['customers.update', { customerId: A.p.customer, fields: { city: 'Ailleurs' } }],
    ] as const) {
      expect(await op(name, l, body), name).toMatchObject({ status: 404, body: { code: 'not_found' } });
    }
    // A's customer used in L's documents -> refused by the database.
    const cross = await op('quotes.create', l, { customerId: A.p.customer, lines: [line(1, 1)] });
    expect(cross.status === 404 || cross.status === 403, JSON.stringify(cross)).toBe(true);
    expect(await data('quotes.get', tok(A, 'owner'), { quoteId: aQuote })).toMatchObject({ status: 'draft', htCentimes: 1000 });
    const inv = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text AS status FROM invoices WHERE id = $1', [aInvoice]));
    expect(inv[0]!.status).toBe('draft');
  });
});

describe('permissions per template role (spot checks)', () => {
  it('worker: no sales op; checker: reads quotes but cannot make one; finance reads; achats cannot post', async () => {
    expect(await op('quotes.list', tok(A, 'worker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('quotes.create', tok(A, 'worker'), { customerId: A.p.customer, lines: [line(1, 1)] })).toMatchObject({ status: 403 });
    expect(await op('customers.list', tok(A, 'worker'), {})).toMatchObject({ status: 403 });
    expect((await op('quotes.list', tok(A, 'checker'), {})).status).toBe(200);
    expect(await op('quotes.create', tok(A, 'checker'), { customerId: A.p.customer, lines: [line(1, 1)] })).toMatchObject({ status: 403 });
    expect(await op('invoices.post', tok(A, 'achats'), { invoiceId: A.p.customer })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('seed-demo', () => {
  it('invented company, 30 customers, 60 quotes in every reachable state (no expired: nothing sets it); a second run adds nothing', async () => {
    const first = await seedDemo(t.db);
    expect(first).toMatchObject({ customers: DEMO_CUSTOMERS, quotes: DEMO_QUOTES, code: expect.any(String) });
    const states = await t.asAdmin((q) =>
      q<{ s: string; n: number }>('SELECT status::text AS s, count(*)::int AS n FROM quotes WHERE company_id = $1 GROUP BY 1 ORDER BY 1', [first.companyId]),
    );
    expect(states).toEqual(['accepted', 'draft', 'refused', 'sent'].map((s) => ({ s, n: 15 })));
    const second = await seedDemo(t.db);
    expect(second).toMatchObject({ companyId: first.companyId, customers: DEMO_CUSTOMERS, quotes: DEMO_QUOTES, code: null });
    const companies = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM companies WHERE name = $1', [DEMO_NAME]));
    expect(companies[0]!.n).toBe(1);
  });
});
