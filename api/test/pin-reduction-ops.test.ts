// PIN reduction (2026-12-04): the AMOUNT / ONCE / WHEN ops through the API, on the real database. The PIN is decided
// in the database function (1320); the executor binds the caller's session hash. For each AMOUNT op: just at the
// threshold without a PIN -> passes; one centime above -> 401 pin_required and nothing written; above with a fresh PIN
// -> passes and the 60-minute window is renewed; below with a fresh PIN -> passes, the window NOT renewed, nothing
// counted. Then the daily PIN-free total, the status / credit rules, the ONCE grant, the WHEN direction and a batch.
// The gate mechanics themselves: db/test/pin-gates.test.ts. Test values only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import { inTransaction, runBatch, setUserContext, type Session, type SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Pin = 'fresh' | 'stale' | 'none';
let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; pin: Pin }>();
const raw: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const at = c.pin === 'fresh' ? new Date() : c.pin === 'stale' ? new Date(Date.now() - 61 * 60_000) : null;
  return { ...c.ctx, pinVerifiedAt: at };
};
const sessions = mirrorSessions(raw);
/** fresh: PIN typed now; stale: typed 61 minutes ago; none: never typed on this session. */
const tok = (role: Role, pin: Pin): string => {
  const k = `${L.co.companyId}.${role}.${pin}`;
  contexts.set(k, { ctx: { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false }, pin });
  return k;
};
const owner = (pin: Pin) => tok('owner', pin);

type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const PIN = { status: 401, body: { code: 'pin_required' } };
const status = (r: { status: number; body: Body }) => (r.status === 200 ? 200 : `${r.status} ${r.body.code}`);
async function n(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await t.asAdmin((q) => q<{ n: string }>(sql, params)))[0]!.n);
}
/** The PIN-free totals start empty for each case (one person, several families). */
const resetTotals = () => t.asAdmin((q) => q('DELETE FROM public.pin_free_totals WHERE company_id = $1', [L.co.companyId]));
const total = (family: string, role: Role = 'owner') =>
  n(`SELECT coalesce(sum(total_centimes), 0)::text AS n FROM public.pin_free_totals WHERE company_id = $1 AND user_id = $2 AND family = $3`,
    [L.co.companyId, L.co.userIds[role], family]);
/** Was the 60-minute window renewed by the LAST request of this token (the mirrored row is reset at each request)? */
async function renewed(token: string): Promise<boolean> {
  const r = await t.asAdmin((q) => q<{ r: boolean }>(
    `SELECT step_up_renewed_at IS NOT NULL AS r FROM auth.sessions WHERE company_id = $1 AND user_id = $2 AND device_id = $3 AND pin_verified_at > now() - interval '5 minutes'
      ORDER BY pin_verified_at DESC LIMIT 1`, [L.co.companyId, contexts.get(token)!.ctx.userId, L.co.deviceId]));
  return r[0]?.r === true;
}

const DAY = '2026-11-02';
async function newRegister(): Promise<string> {
  return (await data<{ id: string }>('cash.create_register', owner('none'), { clientEventId: randomUUID(), name: `Caisse ${randomUUID().slice(0, 6)}` })).id;
}
async function cashBalance(register: string): Promise<number> {
  return n('SELECT coalesce(sum(amount_centimes), 0)::text AS n FROM cash_movements WHERE register_id = $1', [register]);
}
const opening = (registerId: string, amountCentimes: number) => ({ clientEventId: randomUUID(), registerId, kind: 'opening', amountCentimes, occurredOn: DAY });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier PIN ops', { live: true });
  // A personal phone and a login for each person, so the sessions are known to auth.session_context and the window
  // renewal (auth.renew_step_up) is visible.
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`,
      [L.co.deviceId, createHash('sha256').update(L.co.deviceId).digest('hex')]);
    await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [L.co.companyId]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('AMOUNT: cash.move (10 000 DH)', () => {
  it('at the threshold without a PIN -> passes; one centime above -> 401, nothing written; above with a fresh PIN -> passes, window renewed; below with a fresh PIN -> not renewed, nothing counted', async () => {
    await resetTotals();
    const a = await newRegister();
    expect(status(await op('cash.move', owner('none'), opening(a, 1_000_000)))).toBe(200);
    expect(await total('cash_move')).toBe(1_000_000);
    await resetTotals();
    const b = await newRegister();
    expect(await op('cash.move', owner('none'), opening(b, 1_000_001))).toEqual(PIN);
    expect(await cashBalance(b)).toBe(0);
    expect(await total('cash_move')).toBe(0);
    expect(status(await op('cash.move', owner('fresh'), opening(b, 1_000_001)))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    expect(await cashBalance(b)).toBe(1_000_001);
    const c = await newRegister();
    expect(status(await op('cash.move', owner('fresh'), opening(c, 500)))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(false);
    expect(await total('cash_move')).toBe(0);
  });

  it('the daily PIN-free total: small moves pass until the total would cross 10 000 DH; a 401 adds nothing; a replay asks nothing and adds nothing; another person has his own total', async () => {
    await resetTotals();
    const regs = [await newRegister(), await newRegister(), await newRegister()];
    const first = opening(regs[0]!, 600_000);
    expect(status(await op('cash.move', owner('none'), first))).toBe(200);
    // the same clientEventId again: the first answer, no PIN asked, nothing counted twice
    expect(status(await op('cash.move', owner('none'), first))).toBe(200);
    expect(await total('cash_move')).toBe(600_000);
    expect(await op('cash.move', owner('none'), opening(regs[1]!, 400_001))).toEqual(PIN);
    expect(await total('cash_move')).toBe(600_000);
    expect(status(await op('cash.move', owner('none'), opening(regs[1]!, 400_000)))).toBe(200);
    expect(await total('cash_move')).toBe(1_000_000);
    expect(await op('cash.move', owner('none'), opening(regs[2]!, 1))).toEqual(PIN);
    // the finance person (cash.manage) has a total of his own
    expect(status(await op('cash.move', tok('finance', 'none'), opening(regs[2]!, 1_000_000)))).toBe(200);
    // the next Casablanca day: yesterday's total no longer counts
    await t.asAdmin((q) => q('UPDATE public.pin_free_totals SET day = day - 1 WHERE company_id = $1', [L.co.companyId]));
    const d = await newRegister();
    expect(status(await op('cash.move', owner('none'), opening(d, 1_000_000)))).toBe(200);
  });
});

describe('AMOUNT: cash.count (difference 2 000 DH, plus or minus)', () => {
  it('a difference of 2 000 DH without a PIN passes; 2 000,01 DH -> 401, nothing written; with a fresh PIN it passes and renews; no difference -> no gate', async () => {
    await resetTotals();
    const r = await newRegister();
    await data('cash.move', owner('fresh'), opening(r, 1_000_000));
    expect(status(await op('cash.count', owner('none'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 800_000 }))).toBe(200);
    expect(await cashBalance(r)).toBe(800_000);
    await resetTotals();
    expect(await op('cash.count', owner('none'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 1_000_001 })).toEqual(PIN);
    expect(await cashBalance(r)).toBe(800_000);
    expect(status(await op('cash.count', owner('none'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 800_000 }))).toBe(200);
    expect(await total('cash_count')).toBe(0);
    expect(status(await op('cash.count', owner('fresh'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 1_000_001 }))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    expect(await cashBalance(r)).toBe(1_000_001);
  });
});

describe('AMOUNT: expenses.confirm (2 000 DH TTC, after the reviewer\'s corrections)', () => {
  async function proposed(totalCentimes: number): Promise<string> {
    const rows = await t.asUser({ userId: L.co.userIds.driver, companyId: L.co.companyId }, (q) =>
      q<{ id: string }>('SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS id', [randomUUID(), 'test/ticket.jpg', JSON.stringify({ total_centimes: totalCentimes })]));
    return rows[0]!.id;
  }
  it('2 000 DH without a PIN passes; 2 000,01 DH -> 401 and the expense stays proposed; a fresh PIN confirms it; a lowered total passes without a PIN', async () => {
    await resetTotals();
    const reg = await newRegister();
    await data('cash.move', owner('fresh'), opening(reg, 1_000_000));
    const fields = (totalCentimes: number) => ({ totalCentimes, vatCentimes: 0, vatRateBp: 0, expenseDate: DAY, paidFrom: 'cash', cashRegisterId: reg });
    const a = await proposed(200_000);
    expect(status(await op('expenses.confirm', owner('none'), { clientEventId: randomUUID(), expenseId: a, fields: fields(200_000) }))).toBe(200);
    await resetTotals();
    const b = await proposed(200_001);
    expect(await op('expenses.confirm', owner('none'), { clientEventId: randomUUID(), expenseId: b, fields: fields(200_001) })).toEqual(PIN);
    expect(await n(`SELECT count(*)::text AS n FROM expenses WHERE id = $1 AND status = 'proposed'`, [b])).toBe(1);
    expect(status(await op('expenses.confirm', owner('fresh'), { clientEventId: randomUUID(), expenseId: b, fields: fields(200_001) }))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    // the total read is the corrected one: a 3 000 DH ticket corrected to 1 500 DH passes without a PIN
    const c = await proposed(300_000);
    expect(status(await op('expenses.confirm', owner('none'), { clientEventId: randomUUID(), expenseId: c, fields: fields(150_000) }))).toBe(200);
  });
});

describe('AMOUNT: supplier_payments.record and supplier_payments.set_status (10 000 DH, one family)', () => {
  /** A register with 500 000 DH in it (opened with a fresh PIN: nothing counted). */
  const fundedRegister = async () => {
    const r = await newRegister();
    await data('cash.move', owner('fresh'), opening(r, 50_000_000));
    return r;
  };
  const pay = (amountCentimes: number, cashRegisterId: string, method = 'cash', instrument: object = {}) =>
    ({ clientEventId: randomUUID(), supplierId: L.p.supplier, method, amountCentimes, paidOn: DAY, cashRegisterId: method === 'cash' ? cashRegisterId : null, instrument });
  const payments = () => n(`SELECT count(*)::text AS n FROM payments WHERE company_id = $1 AND direction = 'out'`, [L.co.companyId]);

  it('record: at 10 000 DH without a PIN passes; 10 000,01 DH -> 401, no payment; a fresh PIN records it', async () => {
    await resetTotals();
    const reg = await fundedRegister();
    expect(status(await op('supplier_payments.record', owner('none'), pay(1_000_000, reg)))).toBe(200);
    await resetTotals();
    const before = await payments();
    expect(await op('supplier_payments.record', owner('none'), pay(1_000_001, reg))).toEqual(PIN);
    expect(await payments()).toBe(before);
    expect(status(await op('supplier_payments.record', owner('fresh'), pay(1_000_001, reg)))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    expect(await payments()).toBe(before + 1);
  });

  it('set_status: deposited / cleared free at any amount; cancelled / bounced gated above 10 000 DH', async () => {
    await resetTotals();
    const reg = await fundedRegister();
    const cheque = (await data<{ id: string }>('supplier_payments.record', owner('fresh'), pay(5_000_000, reg, 'cheque', { instrumentNumber: `CHQ-${randomUUID().slice(0, 6)}` }))).id;
    const set = (pin: Pin, paymentId: string, s: string) => op('supplier_payments.set_status', owner(pin), { clientEventId: randomUUID(), paymentId, status: s, statusOn: DAY });
    expect(status(await set('none', cheque, 'deposited'))).toBe(200);
    expect(status(await set('none', cheque, 'cleared'))).toBe(200);
    expect(await set('none', cheque, 'bounced')).toEqual(PIN);
    expect(await n(`SELECT count(*)::text AS n FROM payments WHERE id = $1 AND status = 'cleared'`, [cheque])).toBe(1);
    expect(status(await set('fresh', cheque, 'bounced'))).toBe(200);
    // a cash payment of exactly 10 000 DH is cancelled without a PIN; 10 000,01 DH asks it
    await resetTotals();
    const at = (await data<{ id: string }>('supplier_payments.record', owner('fresh'), pay(1_000_000, reg))).id;
    const above = (await data<{ id: string }>('supplier_payments.record', owner('fresh'), pay(1_000_001, reg))).id;
    expect(status(await set('none', at, 'cancelled'))).toBe(200);
    await resetTotals();
    expect(await set('none', above, 'cancelled')).toEqual(PIN);
    expect(status(await set('fresh', above, 'cancelled'))).toBe(200);
  });
});

describe('AMOUNT: payments.set_status for a customer payment (5 000 DH); payments.record is free', () => {
  it('a 9 000 DH customer payment is recorded without a PIN; cancelling it asks the PIN; 5 000 DH cancels without; deposited / cleared free', async () => {
    await resetTotals();
    const reg = await newRegister();
    const rec = (amountCentimes: number, method = 'cash', instrument: object = {}) => data<{ id: string }>('payments.record', owner('none'),
      { clientEventId: randomUUID(), customerId: L.p.customer, method, amountCentimes, paidOn: DAY, cashRegisterId: method === 'cash' ? reg : null, instrument });
    const set = (pin: Pin, paymentId: string, s: string) => op('payments.set_status', owner(pin), { clientEventId: randomUUID(), paymentId, status: s, statusOn: DAY });
    const big = (await rec(900_000)).id;
    const at = (await rec(500_000)).id;
    const over = (await rec(500_001)).id;
    expect(status(await set('none', at, 'cancelled'))).toBe(200);
    await resetTotals();
    expect(await set('none', over, 'cancelled')).toEqual(PIN);
    expect(await set('none', big, 'cancelled')).toEqual(PIN);
    expect(await n(`SELECT count(*)::text AS n FROM payments WHERE id = ANY($1::uuid[]) AND status = 'cleared'`, [[over, big]])).toBe(2);
    expect(status(await set('fresh', big, 'cancelled'))).toBe(200);
    const cheque = (await rec(9_000_000, 'cheque', { instrumentNumber: `C-${randomUUID().slice(0, 6)}` })).id;
    expect(status(await set('none', cheque, 'deposited'))).toBe(200);
    expect(status(await set('none', cheque, 'cleared'))).toBe(200);
  });
});

describe('AMOUNT (no counter): customers.set_credit', () => {
  it('none -> none free; lowering free; a raise up to 50 000 DH free; to 50 000,01 DH -> 401; to "no limit" from a value -> 401; a fresh PIN raises', async () => {
    const set = (pin: Pin, creditLimitCentimes: number | null, maxOverdueDays: number | null = null) =>
      op('customers.set_credit', owner(pin), { clientEventId: randomUUID(), customerId: L.p.customer, creditLimitCentimes, maxOverdueDays });
    const limit = async () => (await t.asAdmin((q) => q<{ l: string | null }>('SELECT credit_limit_centimes::text AS l FROM customers WHERE id = $1', [L.p.customer])))[0]!.l;
    expect(await limit()).toBeNull();
    expect(status(await set('none', null, 30))).toBe(200);              // none -> none (days only)
    expect(status(await set('none', 1_000_000))).toBe(200);             // none (infinite) -> 10 000 DH: a lowering
    expect(status(await set('none', 5_000_000))).toBe(200);             // raise to exactly 50 000 DH
    expect(await set('none', 5_000_001)).toEqual(PIN);
    expect(await limit()).toBe('5000000');
    expect(await set('none', null)).toEqual(PIN);                       // a value -> no limit
    expect(await limit()).toBe('5000000');
    expect(status(await set('none', 100_000))).toBe(200);               // lowering
    expect(status(await set('fresh', 9_000_000))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    expect(await limit()).toBe('9000000');
  });
});

describe('WHEN: customers.set_credit_hold asks the PIN only to lift a hold', () => {
  it('putting a hold on is free; lifting it -> 401 and the hold stays; a fresh PIN lifts it', async () => {
    const hold = (pin: Pin, onHold: boolean) =>
      op('customers.set_credit_hold', owner(pin), { clientEventId: randomUUID(), customerId: L.p.customer, onHold, reason: 'Impayés' });
    const held = async () => (await t.asAdmin((q) => q<{ h: boolean }>('SELECT credit_hold AS h FROM customers WHERE id = $1', [L.p.customer])))[0]!.h;
    expect(status(await hold('none', true))).toBe(200);
    expect(await hold('none', false)).toEqual(PIN);
    expect(await held()).toBe(true);
    expect(status(await hold('fresh', false))).toBe(200);
    expect(await held()).toBe(false);
  });
});

describe('ONCE: the opening balances (one grant per person for the three ops, 7 days)', () => {
  const cust = () => ({ clientEventId: randomUUID(), customerId: L.p.customer, reference: `FA-OLD-${randomUUID().slice(0, 8)}`, amountCentimes: 250_000, date: '2026-01-15' });
  const supp = () => ({ clientEventId: randomUUID(), supplierId: L.p.supplier, reference: `FF-OLD-${randomUUID().slice(0, 8)}`, supplierRef: null, amountCentimes: 180_000, date: '2026-01-15' });
  const openings = () => n(`SELECT count(*)::text AS n FROM invoices WHERE company_id = $1 AND kind = 'opening'`, [L.co.companyId]);

  it('first op without a PIN -> 401, nothing written; with a PIN -> passes; 2 hours later without a fresh PIN -> the three ops pass; day 8 -> 401; another person -> 401', async () => {
    const before = await openings();
    expect(await op('customer_open_items.add', owner('stale'), cust())).toEqual(PIN);
    expect(await op('customer_open_items.add', owner('none'), cust())).toEqual(PIN);
    expect(await openings()).toBe(before);
    expect(status(await op('customer_open_items.add', owner('fresh'), cust()))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    await t.asAdmin((q) => q("UPDATE public.pin_grants SET granted_at = now() - interval '2 hours' WHERE company_id = $1", [L.co.companyId]));
    const inv = (await data<{ id: string }>('customer_open_items.add', owner('stale'), cust())).id;
    expect(status(await op('supplier_open_items.add', owner('stale'), supp()))).toBe(200);
    expect(status(await op('ledger.opening_vat_set', owner('stale'), { clientEventId: randomUUID(), kind: 'invoice', documentId: inv, vatCentimes: 41_667, rateBp: 2000 }))).toBe(200);
    // another person of the company has no grant (ventes holds sales.post)
    expect(await op('customer_open_items.add', tok('ventes', 'stale'), cust())).toEqual(PIN);
    // day 8
    await t.asAdmin((q) => q("UPDATE public.pin_grants SET granted_at = now() - interval '7 days 1 minute' WHERE company_id = $1", [L.co.companyId]));
    expect(await op('customer_open_items.add', owner('stale'), cust())).toEqual(PIN);
    expect(await op('supplier_open_items.add', owner('stale'), supp())).toEqual(PIN);
  });
});

describe('AMOUNT: stock.scrap (2 000 DH) and stock.count (5 000 DH) at the cost the movement books', () => {
  beforeAll(async () => {
    // 1 000 planks at 10 DH: 1 000 centimes each
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 1000, 1000000, 'test_opening', NULL, NULL)`, [L.cat.wood, L.cat.warehouse]));
  });
  const level = () => n(`SELECT coalesce(sum(qty_base), 0)::text AS n FROM stock_levels WHERE item_id = $1 AND location_id = $2`, [L.cat.wood, L.cat.warehouse]);
  const scrap = (pin: Pin, qtyBase: number) =>
    op('stock.scrap', owner(pin), { clientEventId: randomUUID(), itemId: L.cat.wood, fromLocationId: L.cat.warehouse, qtyBase, reason: 'Cassé' });
  const count = (pin: Pin, countedQtyBase: number) =>
    op('stock.count', owner(pin), { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, batchId: null, countedQtyBase });

  it('scrap: 200 planks (2 000 DH) without a PIN pass; 200,001 (2 000,01 DH) -> 401, nothing moves; a fresh PIN passes and renews', async () => {
    await resetTotals();
    expect(status(await scrap('none', 200))).toBe(200);
    expect(await level()).toBe(800);
    await resetTotals();
    expect(await scrap('none', 200.001)).toEqual(PIN);
    expect(await level()).toBe(800);
    expect(status(await scrap('fresh', 200.001))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
  });

  it('count: a difference of 500 planks (5 000 DH) without a PIN passes; 500,001 -> 401; a fresh PIN passes; the same quantity -> no gate', async () => {
    await resetTotals();
    const start = await level();
    expect(status(await count('none', start + 500))).toBe(200);
    await resetTotals();
    expect(await count('none', start + 500 - 500.001)).toEqual(PIN);
    expect(await level()).toBe(start + 500);
    expect(status(await count('none', start + 500))).toBe(200);
    expect(await total('stock_adjust')).toBe(0);
    expect(status(await count('fresh', start + 500 - 500.001))).toBe(200);
  });
});

describe('a database pin_required inside a batch line ends the whole request with 401', () => {
  it('tx.attempt re-throws the gate\'s pin_required (never one line\'s error)', async () => {
    const entry = REGISTRY.get('customer_open_items.add')!;
    await t.asAdmin((q) => q('DELETE FROM public.pin_grants WHERE company_id = $1', [L.co.companyId]));
    const run = runBatch({ pool, sessions, now: () => new Date() }, owner('stale'), { name: 'imports.stage', stepUp: false, shop: false }, {},
      async (tx) => tx.attempt(() => tx.run(entry, { clientEventId: randomUUID(), customerId: L.p.customer, reference: `FA-B-${randomUUID().slice(0, 8)}`, amountCentimes: 1000, date: '2026-01-15' })),
      { commit: true, allowEntry: () => true });
    await expect(run).rejects.toMatchObject({ status: 401, code: 'pin_required' });
    await expect(run).rejects.toBeInstanceOf(ApiError);
  });
});

describe('the operator switch is never on inside an API request', () => {
  it('setUserContext forces app.pin_operator off even if the connection had it on; an above-threshold op without a PIN still answers 401', async () => {
    const seen = await inTransaction(pool, async (conn) => {
      await conn.query("SET LOCAL app.pin_operator = 'on'");
      await setUserContext(conn, { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, pinVerifiedAt: null, isShop: false });
      return (await conn.query<{ v: string }>("SELECT current_setting('app.pin_operator') AS v"))[0]!.v;
    });
    expect(seen).toBe('off');
    const reg = await newRegister();
    expect(status(await op('cash.move', owner('none'), opening(reg, 1_000_001)))).toBe('401 pin_required');
  });
});
