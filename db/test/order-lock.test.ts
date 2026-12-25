// 0059 (plan 4b verdict, Brief L): the order lock "as Odoo".
//   app.lock_sales_order / app.unlock_sales_order: rules, permission (sales.manage), company wall,
//   one audit line each, no delivery note touched; cancel / close refused while locked (nothing
//   changes, a draft note beside it stays a draft); after unlock cancel works and cancels the draft
//   (0058); deliveries go on while locked; sales_orders_immutable: only status and locked may change
//   (every role, app_owner included); companies.lock_confirmed_orders: born locked through
//   create_sales_order, confirm_quote and accept_quote; turning it on leaves older orders; setter
//   needs company.edit and only touches the caller's company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier 59');
  B = await seedInvoicing(t, 'Atelier 59 B');
  for (const c of [L, B]) {
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 100000, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]));
  }
});
afterAll(async () => {
  await t.db.close();
});

const val = async <T>(c: InvoicingCo, sql: string, params: unknown[]): Promise<T> =>
  (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(sql, params)))[0]!.v;
const order = (c: InvoicingCo, qty = 10) =>
  val<string>(c, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.cat.wood, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
  ]);
const orderLine = async (o: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1', [o])))[0]!.id;
const draftDn = async (c: InvoicingCo, o: string, qty = 1) =>
  val<string>(c, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.cat.wood, qty, sales_order_line_id: await orderLine(o) }]),
    o,
  ]);
type Fn = 'lock_sales_order' | 'unlock_sales_order' | 'cancel_sales_order' | 'close_sales_order';
const run = (c: InvoicingCo, fn: Fn, o: string, role: 'ventes' | 'owner' | 'checker' | 'worker' = 'ventes') =>
  t.asUser(c.as(role), (q) => q(`SELECT app.${fn}($1)`, [o]));
const row = async (id: string) =>
  (await t.asAdmin((q) => q<{ s: string; locked: boolean }>('SELECT status::text AS s, locked FROM sales_orders WHERE id = $1', [id])))[0]!;
const noteStatus = async (id: string) => (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM delivery_notes WHERE id = $1', [id])))[0]!.s;
const orderAudit = async (id: string) =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'sales_orders' AND row_id = $1 AND action = 'update'`, [id])))[0]!.n;
const noteAudit = async (o: string) =>
  (
    await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log a JOIN delivery_notes d ON d.id::text = a.row_id::text WHERE a.table_name = 'delivery_notes' AND d.sales_order_id = $1`,
        [o],
      ),
    )
  )[0]!.n;
const setLock = (c: InvoicingCo, on: boolean | null, role: 'owner' | 'ventes' | 'admin' = 'owner') =>
  t.asUser(c.as(role), (q) => q('SELECT app.set_company_lock_confirmed_orders($1)', [on]));
const companyFlag = async (c: InvoicingCo) =>
  (await t.asAdmin((q) => q<{ v: boolean }>('SELECT lock_confirmed_orders AS v FROM companies WHERE id = $1', [c.co.companyId])))[0]!.v;

describe('0059 lock / unlock', () => {
  it('open -> locked -> unlocked; twice -> invalid_transition; one audit line each; status untouched', async () => {
    const o = await order(L);
    expect(await row(o)).toEqual({ s: 'open', locked: false });
    await run(L, 'lock_sales_order', o);
    expect(await row(o)).toEqual({ s: 'open', locked: true });
    expect(await orderAudit(o)).toBe(1);
    await expect(run(L, 'lock_sales_order', o)).rejects.toThrow('invalid_transition');
    await run(L, 'unlock_sales_order', o);
    expect(await row(o)).toEqual({ s: 'open', locked: false });
    expect(await orderAudit(o)).toBe(2);
    await expect(run(L, 'unlock_sales_order', o)).rejects.toThrow('invalid_transition');
    expect(await orderAudit(o)).toBe(2);
  });

  it('cancelled / closed order -> lock invalid_transition; unlock on them invalid_transition', async () => {
    const a = await order(L);
    await run(L, 'cancel_sales_order', a);
    const b = await order(L);
    await run(L, 'close_sales_order', b);
    for (const o of [a, b]) {
      await expect(run(L, 'lock_sales_order', o)).rejects.toThrow('invalid_transition');
      await expect(run(L, 'unlock_sales_order', o)).rejects.toThrow('invalid_transition');
      expect((await row(o)).locked).toBe(false);
    }
  });

  it("another company's id -> not_found; sales.view only (checker) and worker -> forbidden_role", async () => {
    const ob = await order(B);
    await expect(run(L, 'lock_sales_order', ob)).rejects.toThrow('not_found');
    await t.asAdmin((q) => q('UPDATE sales_orders SET locked = true WHERE id = $1', [ob]));
    await expect(run(L, 'unlock_sales_order', ob)).rejects.toThrow('not_found');
    expect((await row(ob)).locked).toBe(true);
    const o = await order(L);
    for (const role of ['checker', 'worker'] as const) {
      await expect(run(L, 'lock_sales_order', o, role)).rejects.toThrow('forbidden_role');
    }
    await run(L, 'lock_sales_order', o);
    for (const role of ['checker', 'worker'] as const) {
      await expect(run(L, 'unlock_sales_order', o, role)).rejects.toThrow('forbidden_role');
    }
    expect((await row(o)).locked).toBe(true);
  });

  it('lock / unlock change no delivery note (draft or posted)', async () => {
    const o = await order(L);
    const posted = await draftDn(L, o, 2);
    await t.asUser(L.as('owner'), (q) => q('SELECT app.post_delivery_note($1)', [posted]));
    const dn = await draftDn(L, o, 1);
    const before = await noteAudit(o);
    await run(L, 'lock_sales_order', o);
    await run(L, 'unlock_sales_order', o);
    expect(await noteStatus(dn)).toBe('draft');
    expect(await noteStatus(posted)).toBe('posted');
    expect(await noteAudit(o)).toBe(before);
  });
});

describe('0059 a locked order', () => {
  it('cancel / close -> invalid_transition, nothing changed (the draft stays a draft); deliveries go on; after unlock cancel works and cancels the draft', async () => {
    const o = await order(L);
    await run(L, 'lock_sales_order', o);
    // Deliveries go on: a new note is made and posted.
    const posted = await draftDn(L, o, 1);
    await t.asUser(L.as('owner'), (q) => q('SELECT app.post_delivery_note($1)', [posted]));
    expect(await noteStatus(posted)).toBe('posted');
    const o2 = await order(L);
    await run(L, 'lock_sales_order', o2);
    const dn = await draftDn(L, o2, 1);
    const audit = await orderAudit(o2);
    await expect(run(L, 'cancel_sales_order', o2)).rejects.toThrow('invalid_transition');
    await expect(run(L, 'close_sales_order', o2)).rejects.toThrow('invalid_transition');
    expect(await row(o2)).toEqual({ s: 'open', locked: true });
    expect(await noteStatus(dn)).toBe('draft');
    expect(await orderAudit(o2)).toBe(audit);
    await run(L, 'unlock_sales_order', o2);
    await run(L, 'cancel_sales_order', o2);
    expect(await row(o2)).toEqual({ s: 'cancelled', locked: false });
    expect(await noteStatus(dn)).toBe('cancelled');
  });

  it('a locked order with a posted note: invalid_transition comes before document_linked', async () => {
    const o = await order(L);
    const posted = await draftDn(L, o, 1);
    await t.asUser(L.as('owner'), (q) => q('SELECT app.post_delivery_note($1)', [posted]));
    await run(L, 'lock_sales_order', o);
    await expect(run(L, 'cancel_sales_order', o)).rejects.toThrow('invalid_transition');
    await run(L, 'unlock_sales_order', o);
    await expect(run(L, 'cancel_sales_order', o)).rejects.toThrow('document_linked');
  });
});

describe('0059 sales_orders_immutable: status and locked only', () => {
  const tries: [string, string][] = [
    ['order_date', `order_date = order_date - 1`],
    ['ttc', `ht_centimes = ht_centimes + 1, ttc_centimes = ttc_centimes + 1`],
    ['prices_include_vat', `prices_include_vat = NOT prices_include_vat`],
  ];
  it('any other column -> immutable_row as the admin connection and as app_owner; locked alone is allowed', async () => {
    const o = await order(L);
    for (const [, set] of tries) {
      await expect(t.asAdmin((q) => q(`UPDATE sales_orders SET ${set} WHERE id = $1`, [o]))).rejects.toThrow('immutable_row');
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(`UPDATE sales_orders SET ${set} WHERE id = $1`, [o]);
        }),
      ).rejects.toThrow('immutable_row');
    }
    await expect(t.asAdmin((q) => q(`UPDATE sales_orders SET number = number + 1000 WHERE id = $1`, [o]))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q(`DELETE FROM sales_orders WHERE id = $1`, [o]))).rejects.toThrow('immutable_row');
    await t.asAdmin((q) => q('UPDATE sales_orders SET locked = true WHERE id = $1', [o]));
    expect(await row(o)).toEqual({ s: 'open', locked: true });
  });

  it('app_user has no UPDATE on sales_orders (lock only through the functions)', async () => {
    const o = await order(L);
    await expect(t.asUser(L.as('owner'), (q) => q('UPDATE sales_orders SET locked = true WHERE id = $1', [o]))).rejects.toThrow(/permission denied/);
    expect((await row(o)).locked).toBe(false);
  });
});

describe('0059 companies.lock_confirmed_orders', () => {
  const LINES = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
  const draftQuote = (c: InvoicingCo) => val<string>(c, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, LINES]);

  it('off by default: a confirmed order is born unlocked; on: born locked via create_sales_order, confirm_quote and accept_quote; turning it on leaves older orders', async () => {
    const C = await seedInvoicing(t, 'Atelier 59 C');
    expect(await companyFlag(C)).toBe(false);
    const older = await order(C);
    const fromQuote = await val<string>(C, 'SELECT app.confirm_quote($1)::text AS v', [await draftQuote(C)]);
    expect((await row(older)).locked).toBe(false);
    expect((await row(fromQuote)).locked).toBe(false);
    await setLock(C, true);
    expect(await companyFlag(C)).toBe(true);
    expect((await row(older)).locked).toBe(false);
    expect((await row(fromQuote)).locked).toBe(false);
    const direct = await order(C);
    const confirmed = await val<string>(C, 'SELECT app.confirm_quote($1)::text AS v', [await draftQuote(C)]);
    const sent = await draftQuote(C);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.send_quote($1)', [sent]));
    const accepted = await val<string>(C, 'SELECT app.accept_quote($1)::text AS v', [sent]);
    for (const o of [direct, confirmed, accepted]) expect(await row(o)).toEqual({ s: 'open', locked: true });
    // Born locked: cancel refused until unlocked.
    await expect(run(C, 'cancel_sales_order', direct)).rejects.toThrow('invalid_transition');
    await setLock(C, false);
    expect((await row(direct)).locked).toBe(true);
    expect((await row(await order(C))).locked).toBe(false);
  });

  it('a value given at insert is overridden by the setting (admin insert)', async () => {
    const C = await seedInvoicing(t, 'Atelier 59 D');
    const o = await order(C);
    const copy = await t.asAdmin((q) =>
      q<{ locked: boolean }>(
        `INSERT INTO sales_orders (company_id, number, year, customer_id, order_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by, locked)
         SELECT company_id, number + 500, year, customer_id, order_date, prices_include_vat, 0, 0, 0, created_by, true FROM sales_orders WHERE id = $1
         RETURNING locked`,
        [o],
      ),
    );
    expect(copy[0]!.locked).toBe(false);
  });

  it('setter: company.edit only (ventes -> forbidden_role); NULL -> invalid_event; company wall (B untouched); members read the flag', async () => {
    const C = await seedInvoicing(t, 'Atelier 59 E');
    const D = await seedInvoicing(t, 'Atelier 59 F');
    await expect(setLock(C, true, 'ventes')).rejects.toThrow('forbidden_role');
    await expect(setLock(C, null)).rejects.toThrow('invalid_event');
    expect(await companyFlag(C)).toBe(false);
    await setLock(C, true);
    expect(await companyFlag(C)).toBe(true);
    expect(await companyFlag(D)).toBe(false);
    const seen = await t.asUser(C.as('worker'), (q) => q<{ v: boolean }>('SELECT lock_confirmed_orders AS v FROM companies WHERE id = app.current_company_id()'));
    expect(seen[0]!.v).toBe(true);
    await expect(t.asUser(C.as('owner'), (q) => q('UPDATE companies SET lock_confirmed_orders = false WHERE id = $1', [C.co.companyId]))).rejects.toThrow(
      /permission denied/,
    );
  });
});
