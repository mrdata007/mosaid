// 1601, two connections (real PostgreSQL only: PGlite has one connection). The same credit is never paid back or used twice,
// whoever comes first: another refund, the same tap sent twice, an allocation, a release, a cancelled payment, a bank match.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;
const ROUNDS = 8;

describe.skipIf(!url)('customer refunds on two connections (real Postgres)', () => {
  let t: TestDb;
  let c1: Db;
  let c2: Db;
  let pid2: number;
  let c: InvoicingCo;
  let box: string;
  let round = 0;

  beforeAll(async () => {
    t = await createTestDb();
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
  }, 300_000);
  afterAll(async () => {
    await c1?.close();
    await c2?.close();
    await t?.db.close();
  });

  const val = async <T>(sql: string, args: unknown[] = []): Promise<T> => (await t.asUser(c.as('admin'), (q) => q<{ v: T }>(sql, args)))[0]!.v;
  const count = async (): Promise<number> => Number((await t.db.query<{ n: string }>('SELECT count(*)::text AS n FROM customer_refunds WHERE company_id = $1 AND cancelled_at IS NULL', [c.co.companyId]))[0]!.n);

  // The box holds plenty: what stops the second one is the credit, not the cash.
  beforeEach(async () => {
    c = await seedInvoicing(t, `Course remboursement ${++round}`);
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]));
    box = await val<string>(`SELECT app.create_cash_register('Caisse', NULL)::text AS v`);
    await val(`SELECT app.post_cash_movement($1, 'opening', 1000000, '2025-01-02', NULL)::text AS v`, [box]);
  });

  async function begin(conn: Db, role: 'admin' | 'finance'): Promise<void> {
    await conn.exec('BEGIN');
    await conn.exec('SET LOCAL ROLE app_user');
    await conn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`, [c.co.userIds[role], c.co.companyId]);
  }
  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 500; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }
  /** Ends the transaction as soon as the call settles: commit on success, roll back on error. */
  const settle = (conn: Db, call: Promise<unknown>): Promise<string> => call.then(
    async () => { await conn.exec('COMMIT'); return 'ok'; },
    async (e: unknown) => { await conn.exec('ROLLBACK'); return e instanceof Error ? e.message : String(e); });
  /** `first` holds its locks, `second` must wait for it, then `first` commits: how the second one ends. */
  async function inOrder(first: (conn: Db) => Promise<unknown>, second: (conn: Db) => Promise<unknown>): Promise<string> {
    await begin(c1, 'admin');
    await begin(c2, 'finance');
    await first(c1);
    const waiting = settle(c2, second(c2));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    return waiting;
  }

  const invoice = async (on: string): Promise<string> => {
    const id = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100000)], on);
    await approveInvoiceText(t, c, id);
    await postInvoice(t, c.as('office'), id);
    return id;
  };
  const pay = (inv: string | null, amount = 120000): Promise<string> =>
    val<string>(`SELECT app.record_customer_payment_once($1, $2, 'cash', $5, '2025-03-10', '{}'::jsonb, $3, $4::jsonb, NULL)::text AS v`,
      [randomUUID(), c.p.customer, box, JSON.stringify(inv ? [{ document_id: inv, amount_centimes: amount }] : []), amount]);
  /** An invoice of 1 200 DH paid in cash, in one payment or several, then fully credited. */
  async function credited(parts = [120000]): Promise<{ payment: string; credit: string; allocation: string; payments: string[]; allocations: string[] }> {
    const inv = await invoice('2025-03-03');
    const payments: string[] = [];
    for (const part of parts) payments.push(await pay(inv, part));
    const credit = await val<string>(`SELECT app.create_credit_note($1, (SELECT jsonb_agg(jsonb_build_object('invoice_line_id', id, 'qty', 1)) FROM invoice_lines WHERE invoice_id = $1), '2025-04-05')::text AS v`, [inv]);
    await val('SELECT app.post_credit_note_once($1, $2)::text AS v', [randomUUID(), credit]);
    const allocations: string[] = [];
    for (const p of payments) allocations.push(await val<string>('SELECT id::text AS v FROM payment_allocations WHERE payment_id = $1', [p]));
    return { payment: payments[0]!, credit, allocation: allocations[0]!, payments, allocations };
  }
  const refund = (conn: Db, credit: string | null, amount = 120000, event = randomUUID()): Promise<{ id: string }[]> =>
    conn.query(`SELECT app.record_customer_refund_once($1, $2, $3, 'cash', $4, '2025-04-10', $5, NULL, NULL)::text AS id`, [event, c.p.customer, credit, amount, box]);
  const release = (conn: Db, allocation: string) => conn.query('SELECT app.release_allocation($1)', [allocation]);
  const allocate = (conn: Db, payment: string, inv: string) => conn.query('SELECT app.allocate_payment($1, $2, 120000)', [payment, inv]);
  const undoPayment = (conn: Db, payment: string) => conn.query(`SELECT app.set_payment_status($1, 'cancelled', '2025-04-12')`, [payment]);

  it('two people refund the same credit: the second waits, then there is no credit left', async () => {
    const { credit } = await credited();
    expect(await inOrder((x) => refund(x, credit), (x) => refund(x, credit))).toBe('refund_above_credit');
    expect(await count()).toBe(1);
    // one from the credit note, one from the customer: the same money
    const free = await pay(null);
    expect(free).toBeTruthy();
    expect(await inOrder((x) => refund(x, null), (x) => refund(x, null, 1))).toBe('refund_above_credit');
    expect(await count()).toBe(2);
  });

  it(`${ROUNDS} free races on one credit: exactly one refund each time`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await pay(null, 10000); // small: the PIN-free total of the day (5 000 DH) must not be what stops the second one
      await begin(c1, 'admin');
      await begin(c2, 'finance');
      const results = await Promise.all([settle(c1, refund(c1, null, 10000)), settle(c2, refund(c2, null, 10000))]);
      expect([...results].sort()).toEqual(['ok', 'refund_above_credit']);
      expect(await count()).toBe(i + 1);
    }
  });

  it('the same tap sent twice at once: one refund, the same answer', async () => {
    await pay(null);
    await pay(null); // enough credit for two: only the event stops the second one
    const event = randomUUID();
    await begin(c1, 'finance');
    await begin(c2, 'finance');
    const [one] = await refund(c1, null, 120000, event);
    let two: { id: string }[] = [];
    const waiting = settle(c2, refund(c2, null, 120000, event).then((r) => { two = r; }));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await waiting).toBe('ok');
    expect(two[0]!.id).toBe(one!.id);
    expect(await count()).toBe(1);
  });

  it('a refund and an allocation of the same payment', async () => {
    const inv = await invoice('2025-03-03');
    const first = await pay(null);
    expect(await inOrder((x) => refund(x, null), (x) => allocate(x, first, inv))).toBe('over_allocated');
    const second = await pay(null);
    expect(await inOrder((x) => allocate(x, second, inv), (x) => refund(x, null))).toBe('refund_above_credit');
    expect(await count()).toBe(1);
  });

  it('a refund and the release of the payment it rests on', async () => {
    const a = await credited();
    expect(await inOrder((x) => refund(x, a.credit), (x) => release(x, a.allocation))).toBe('refund_linked');
    const b = await credited();
    expect(await inOrder((x) => release(x, b.allocation), (x) => refund(x, b.credit))).toBe('refund_above_credit');
    expect(await count()).toBe(1);
  });

  it('a refund and the cancellation of the payment it rests on', async () => {
    const a = await credited();
    expect(await inOrder((x) => refund(x, a.credit), (x) => undoPayment(x, a.payment))).toBe('refund_linked');
    const free = await pay(null);
    expect(await inOrder((x) => undoPayment(x, free), (x) => refund(x, null))).toBe('refund_above_credit');
    expect(await count()).toBe(1);
  });

  it('two payments of one refunded invoice taken off it at the same moment: the second waits, and one of them stays', async () => {
    const half = [60000, 60000];
    const given = async () => {
      const x = await credited(half);
      await begin(c1, 'admin');
      await refund(c1, x.credit, 60000);
      await c1.exec('COMMIT');
      return x;
    };
    const a = await given();
    expect(await inOrder((x) => release(x, a.allocations[0]!), (x) => undoPayment(x, a.payments[1]!))).toBe('refund_linked');
    const b = await given();
    expect(await inOrder((x) => undoPayment(x, b.payments[0]!), (x) => release(x, b.allocations[1]!))).toBe('refund_linked');
    const d = await given();
    expect(await inOrder((x) => release(x, d.allocations[0]!), (x) => release(x, d.allocations[1]!))).toBe('refund_linked');
  });

  it('two cancellations of one refund, and a cancellation against its bank match', async () => {
    const { credit } = await credited();
    const undo = (conn: Db, id: string, on = '2025-04-28') => conn.query('SELECT app.cancel_customer_refund_once($1, $2, $3::date, $4)', [randomUUID(), id, on, 'Erreur']);
    await begin(c1, 'admin');
    const [cash] = await refund(c1, credit);
    await c1.exec('COMMIT');
    expect(await inOrder((x) => undo(x, cash!.id, '2025-04-15'), (x) => undo(x, cash!.id, '2025-04-15'))).toBe('already_decided');

    const bank = randomUUID();
    const key = randomUUID();
    await t.asAdmin((q) => q('INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [key, c.co.companyId, 'test:' + Buffer.alloc(60).toString('base64')]));
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.bank_account_add_once($1, $2, 'Compte', 'Banque fictive', $3, $4, '0000', $5)`,
      [randomUUID(), bank, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)]), (randomUUID() + randomUUID()).replaceAll('-', '')]));
    const transfer = async (): Promise<string> => val<string>(`SELECT app.record_customer_refund_once($1, $2, $3, 'transfer', 60000, '2025-04-20', NULL, $4, NULL)::text AS v`, [randomUUID(), c.p.customer, credit, bank]);
    const [one, two] = [await transfer(), await transfer()];
    const sheet = (await t.asUser(c.as('owner'), (q) => q<{ v: string }>(`SELECT app.bank_statement_grid_once($1, $2, '2025-04-01', '2025-04-30', 500000, 380000, $3)::text AS v`,
      [randomUUID(), bank, JSON.stringify([['2025-04-21', 'VIREMENT EMIS 1', '-60000', '440000'], ['2025-04-22', 'VIREMENT EMIS 2', '-60000', '380000']])])))[0]!.v;
    const lines = await t.asUser(c.as('owner'), (q) => q<{ id: string }>('SELECT id FROM app.bank_lines($1)', [sheet]));
    const match = (conn: Db, line: string, id: string) => conn.query('SELECT app.bank_confirm_once($1, $2, $3)', [randomUUID(), line, JSON.stringify([{ kind: 'customer_refund', id, amount: '60000', action: 'link' }])]);
    expect(await inOrder((x) => match(x, lines[0]!.id, one), (x) => undo(x, one))).toBe('refund_matched');
    expect(await inOrder((x) => undo(x, two), (x) => match(x, lines[1]!.id, two))).toBe('not_found');
    expect(await count()).toBe(1);
  });
});
