// Rep scope & price list isolation tests against 0166_sales_reps.sql and 0169_wholesale_fixes.sql:
//   a. customer reassigned from rep A to rep B (rep A loses visibility, rep B gains it),
//   b. deactivated rep (sees nothing across RLS and rep RPCs),
//   c. rep whose scope is null / own-only (sees only own assigned customers, quotes, orders),
//   d. default price list branch of app._rep_price_list_ok (limited rep sees default + own customers'
//      price lists, never another rep's or unassigned non-default price list).
// Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let repA: UserCtx;
let repB: UserCtx;
let repEmpty: UserCtx;

let CA = '';
let CB = '';
let CN = '';
let quoteA = '';
let quoteB = '';
let quoteN = '';
let orderA = '';
let orderB = '';
let orderN = '';

let defaultList = '';
let listA = '';
let listB = '';
let unassignedList = '';

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const owner = () => c.as('owner');
const ventes = () => c.as('ventes');

const newCustomer = (name: string) =>
  val<string>(owner(), 'SELECT app.create_customer($1, $2)::text AS v', [name, `file:${randomUUID()}`]);
const setRep = (cu: string, user: string | null) =>
  t.asUser(ventes(), (q) => q('SELECT app.set_customer_salesperson($1, $2)', [cu, user]));
const setScope = (role: string | null, user: string | null, scope: string | null) =>
  t.asUser(owner(), (q) => q('SELECT app.set_rep_scope($1, $2, $3)', [role, user, scope]));
const saveList = (p: object) =>
  val<string>(owner(), 'SELECT app.save_price_list($1::jsonb)::text AS v', [JSON.stringify(p)]);
const saveRule = (p: object) =>
  val<string>(owner(), 'SELECT app.save_price_list_rule($1::jsonb)::text AS v', [JSON.stringify(p)]);

type Row = Record<string, unknown>;
const repCustomers = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_customers() AS v');
const repQuotes = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_quotes() AS v');
const repOrders = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_orders() AS v');
const repQuote = (who: UserCtx, id: string) => val<Row | null>(who, 'SELECT app.rep_quote($1) AS v', [id]);
const visibleLists = (who: UserCtx) =>
  val<string[]>(who, 'SELECT coalesce(array_agg(id::text ORDER BY id), $1) AS v FROM price_lists', ['{}']);
const visibleRuleLists = (who: UserCtx) =>
  val<string[]>(who, 'SELECT coalesce(array_agg(DISTINCT price_list_id::text ORDER BY price_list_id::text), $1) AS v FROM price_list_rules', ['{}']);
const visibleCustomerPrices = (who: UserCtx) =>
  val<string[]>(who, 'SELECT coalesce(array_agg(customer_id::text ORDER BY customer_id), $1) AS v FROM customer_item_prices', ['{}']);
const previewCount = (who: UserCtx, listId: string) =>
  val<number>(who, 'SELECT count(*)::int AS v FROM app.price_list_preview($1)', [listId]);
const priceListOk = (who: UserCtx, listId: string) =>
  val<boolean>(who, 'SELECT app._rep_price_list_ok($1) AS v', [listId]);
const sorted = (arr: string[]) => [...arr].sort();

async function addRepUser(displayName: string): Promise<UserCtx> {
  const userId = await t.asAdmin(async (q) => {
    const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [displayName]))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [c.co.companyId, u, c.co.roleIds.rep]);
    return u;
  });
  return { userId, companyId: c.co.companyId };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Rep Scope Isolation Co');
  repA = c.as('rep');
  repB = await addRepUser('Rep B');
  repEmpty = await addRepUser('Rep Empty');

  CA = await newCustomer('Client Alpha');
  CB = await newCustomer('Client Beta');
  CN = await newCustomer('Client Unassigned');

  await setRep(CA, repA.userId);
  await setRep(CB, repB.userId);

  quoteA = await val<string>(ventes(), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CA, JSON.stringify([serviceLine(10000)])]);
  quoteB = await val<string>(ventes(), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CB, JSON.stringify([serviceLine(20000)])]);
  quoteN = await val<string>(ventes(), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CN, JSON.stringify([serviceLine(30000)])]);

  orderA = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CA, JSON.stringify([serviceLine(11000)])]);
  orderB = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CB, JSON.stringify([serviceLine(22000)])]);
  orderN = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CN, JSON.stringify([serviceLine(33000)])]);

  await t.asUser(owner(), (q) =>
    q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: c.chair, sale_price_centimes: 50000, sale_vat_rate_bp: 2000 })]),
  );
  await t.asUser(owner(), (q) =>
    q('SELECT app.save_customer_price($1::jsonb)', [JSON.stringify({ customer_id: CA, item_id: c.chair, price_centimes: 47000 })]),
  );
  await t.asUser(owner(), (q) =>
    q('SELECT app.save_customer_price($1::jsonb)', [JSON.stringify({ customer_id: CB, item_id: c.chair, price_centimes: 46000 })]),
  );

  defaultList = await saveList({ name: 'Tarif Defaut' });
  await saveList({ id: defaultList, is_default: true });
  listA = await saveList({ name: 'Tarif Alpha' });
  listB = await saveList({ name: 'Tarif Beta' });
  unassignedList = await saveList({ name: 'Tarif Non Assigne' });

  for (const listId of [defaultList, listA, listB, unassignedList]) {
    await saveRule({ price_list_id: listId, item_id: c.chair, discount_bp: 500 });
  }
  await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [CA, listA]));
  await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [CB, listB]));
  await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [CN, unassignedList]));
});

afterAll(async () => {
  await t.db.close();
});

describe('rep scope & price list isolation (0166 / 0169)', () => {
  it('a. reassigning a customer from rep A to rep B transfers full visibility and revokes rep A access', async () => {
    // Before reassignment: repA owns CA, repB owns CB
    expect((await repCustomers(repA)).map((r) => r.id)).toEqual([CA]);
    expect((await repCustomers(repB)).map((r) => r.id)).toEqual([CB]);
    expect(await repQuote(repA, quoteA)).toMatchObject({ id: quoteA, customerId: CA });
    expect(await repQuote(repB, quoteA)).toBeNull();
    expect(await visibleLists(repA)).toEqual(sorted([defaultList, listA]));
    expect(await visibleLists(repB)).toEqual(sorted([defaultList, listB]));

    try {
      // Reassign CA from repA -> repB
      await setRep(CA, repB.userId);

      // repA loses all visibility on CA (customers, quotes, orders, prices, price list, rep writes)
      expect(await repCustomers(repA)).toEqual([]);
      expect(await repQuotes(repA)).toEqual([]);
      expect(await repOrders(repA)).toEqual([]);
      expect(await repQuote(repA, quoteA)).toBeNull();
      expect(await visibleCustomerPrices(repA)).toEqual([]);
      expect(await visibleLists(repA)).toEqual([defaultList]);
      expect(await visibleRuleLists(repA)).toEqual([defaultList]);
      await expect(previewCount(repA, listA)).rejects.toThrow('not_found');
      await expect(
        val(repA, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes AS v', [CA, c.chair]),
      ).rejects.toThrow('not_found');
      await expect(
        val(repA, 'SELECT app.rep_create_quote_once($1, $2, $3::jsonb, NULL)::text AS v', [randomUUID(), CA, JSON.stringify([serviceLine(1000)])]),
      ).rejects.toThrow('not_found');

      // repB gains visibility on CA (customers, quotes, orders, prices, price list)
      expect(sorted((await repCustomers(repB)).map((r) => String(r.id)))).toEqual(sorted([CA, CB]));
      expect(sorted((await repQuotes(repB)).map((r) => String(r.id)))).toEqual(sorted([quoteA, quoteB]));
      expect(sorted((await repOrders(repB)).map((r) => String(r.id)))).toEqual(sorted([orderA, orderB]));
      expect(await repQuote(repB, quoteA)).toMatchObject({ id: quoteA, customerId: CA });
      expect(await visibleCustomerPrices(repB)).toEqual(sorted([CA, CB]));
      expect(await visibleLists(repB)).toEqual(sorted([defaultList, listA, listB]));
      expect(await previewCount(repB, listA)).toBe(1);
      expect(await val<number>(repB, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes::int AS v', [CA, c.chair])).toBe(47000);
    } finally {
      await setRep(CA, repA.userId);
    }
  });

  it('b. deactivated rep sees nothing via RLS and is rejected by rep RPCs', async () => {
    await t.asUser(owner(), (q) => q('SELECT app.set_member_active($1, false)', [repB.userId]));
    try {
      expect(await val<string | null>(repB, 'SELECT app.current_company_id()::text AS v')).toBeNull();

      // Direct RLS reads return empty
      expect(await visibleLists(repB)).toEqual([]);
      expect(await visibleRuleLists(repB)).toEqual([]);
      expect(await visibleCustomerPrices(repB)).toEqual([]);
      expect(await val<number>(repB, 'SELECT count(*)::int AS v FROM customers')).toBe(0);
      expect(await val<number>(repB, 'SELECT count(*)::int AS v FROM quotes')).toBe(0);
      expect(await val<number>(repB, 'SELECT count(*)::int AS v FROM sales_orders')).toBe(0);

      // Rep RPCs reject with not_member
      await expect(repCustomers(repB)).rejects.toThrow('not_member');
      await expect(repQuotes(repB)).rejects.toThrow('not_member');
      await expect(repOrders(repB)).rejects.toThrow('not_member');
      await expect(repQuote(repB, quoteB)).rejects.toThrow('not_member');
      await expect(previewCount(repB, defaultList)).rejects.toThrow('not_member');
      await expect(
        val(repB, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes AS v', [CB, c.chair]),
      ).rejects.toThrow('not_member');
      await expect(
        val(repB, 'SELECT app.rep_create_quote_once($1, $2, $3::jsonb, NULL)::text AS v', [randomUUID(), CB, JSON.stringify([serviceLine(1000)])]),
      ).rejects.toThrow('not_member');
    } finally {
      await t.asUser(owner(), (q) => q('SELECT app.set_member_active($1, true)', [repB.userId]));
    }
    // Restored after reactivation
    expect((await repCustomers(repB)).map((r) => r.id)).toEqual([CB]);
  });

  it('c. rep with null (unset) or explicit own scope sees only own assigned customers, quotes, and orders', async () => {
    // Ensure no rep_scopes rows exist for rep role or repA (null scope -> defaults to 'own')
    await setScope(c.co.roleIds.rep, null, null);
    await setScope(null, repA.userId, null);

    const rawScopeRows = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM public.rep_scopes WHERE company_id = $1', [c.co.companyId]),
    );
    expect(rawScopeRows[0]!.n).toBe(0);

    expect(await val<string>(repA, 'SELECT app.my_rep_scope() AS v')).toBe('own');
    expect(await val<boolean>(repA, 'SELECT app._rep_limited() AS v')).toBe(true);
    expect(await val<boolean>(repA, 'SELECT app._rep_list_limited() AS v')).toBe(true);

    expect((await repCustomers(repA)).map((r) => r.id)).toEqual([CA]);
    expect((await repQuotes(repA)).map((r) => r.id)).toEqual([quoteA]);
    expect((await repOrders(repA)).map((r) => r.id)).toEqual([orderA]);
    expect(await repQuote(repA, quoteB)).toBeNull();
    expect(await repQuote(repA, quoteN)).toBeNull();

    // Explicit person 'own' overrides role 'all'
    await setScope(c.co.roleIds.rep, null, 'all');
    await setScope(null, repA.userId, 'own');
    try {
      expect(await val<string>(repA, 'SELECT app.my_rep_scope() AS v')).toBe('own');
      expect((await repCustomers(repA)).map((r) => r.id)).toEqual([CA]);
      expect((await repQuotes(repA)).map((r) => r.id)).toEqual([quoteA]);
      expect((await repOrders(repA)).map((r) => r.id)).toEqual([orderA]);
      expect((await repCustomers(repB)).map((r) => r.id)).toContain(CA);
    } finally {
      await setScope(c.co.roleIds.rep, null, null);
      await setScope(null, repA.userId, null);
    }
  });

  it('d. default price list branch of app._rep_price_list_ok exposes default + own customer lists only', async () => {
    // Direct helper checks for repA (has CA -> listA)
    expect(await priceListOk(repA, defaultList)).toBe(true);
    expect(await priceListOk(repA, listA)).toBe(true);
    expect(await priceListOk(repA, listB)).toBe(false);
    expect(await priceListOk(repA, unassignedList)).toBe(false);

    // Direct helper checks for repB (has CB -> listB)
    expect(await priceListOk(repB, defaultList)).toBe(true);
    expect(await priceListOk(repB, listB)).toBe(true);
    expect(await priceListOk(repB, listA)).toBe(false);
    expect(await priceListOk(repB, unassignedList)).toBe(false);

    // Rep with zero assigned customers still gets the default price list, and nothing else
    expect(await repCustomers(repEmpty)).toEqual([]);
    expect(await priceListOk(repEmpty, defaultList)).toBe(true);
    expect(await priceListOk(repEmpty, listA)).toBe(false);
    expect(await priceListOk(repEmpty, listB)).toBe(false);
    expect(await priceListOk(repEmpty, unassignedList)).toBe(false);
    expect(await visibleLists(repEmpty)).toEqual([defaultList]);
    expect(await visibleRuleLists(repEmpty)).toEqual([defaultList]);
    expect(await previewCount(repEmpty, defaultList)).toBe(1);
    await expect(previewCount(repEmpty, listA)).rejects.toThrow('not_found');
    await expect(previewCount(repEmpty, listB)).rejects.toThrow('not_found');
    await expect(previewCount(repEmpty, unassignedList)).rejects.toThrow('not_found');

    // Switching default list immediately updates which list repEmpty can see
    await saveList({ id: unassignedList, is_default: true });
    try {
      expect(await priceListOk(repEmpty, unassignedList)).toBe(true);
      expect(await priceListOk(repEmpty, defaultList)).toBe(false);
      expect(await visibleLists(repEmpty)).toEqual([unassignedList]);
      expect(await previewCount(repEmpty, unassignedList)).toBe(1);
      await expect(previewCount(repEmpty, defaultList)).rejects.toThrow('not_found');
    } finally {
      await saveList({ id: defaultList, is_default: true });
    }
  });
});
