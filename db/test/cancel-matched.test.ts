// 1607 (MONEY): a payment, an expense or a customer refund matched to a bank statement line cannot be cancelled before that
// match is undone (bank_matched, refund_matched). A cheque the bank returns is not a cancellation: it stays recordable. Fixed past dates, made-up amounts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); }, 300_000);
afterAll(async () => { await t?.db.close(); });

interface Co extends InvoicingCo { bank: string; category: string }
const val = async <T>(who: UserCtx, sql: string, args: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, args)))[0]!.v;

let n = 0;
async function company(): Promise<Co> {
  const c = await seedInvoicing(t, `Rapprochement annulé ${++n}`);
  const [bank, key] = [randomUUID(), randomUUID()];
  await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]));
  await t.asAdmin((q) => q('INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [key, c.co.companyId, 'test:' + Buffer.alloc(60).toString('base64')]));
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.bank_account_add_once($1, $2, 'Compte', 'Banque fictive', $3, $4, '0000', $5)`,
    [randomUUID(), bank, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)]), (randomUUID() + randomUUID()).replaceAll('-', '')]));
  const category = await val<string>(c.as('admin'), `SELECT app.create_expense_category('Péage')::text AS v`);
  return { ...c, bank, category };
}

const instrument = (number?: string) => JSON.stringify(number ? { number, bank_name: 'Banque fictive', drawer_name: 'Client fictif' } : {});
const paidIn = (c: Co, amount = 120000, o: { cheque?: string; inv?: string } = {}): Promise<string> =>
  val(c.as('finance'), `SELECT app.record_customer_payment_once($1, $2, $3::app.payment_method, $4, '2025-03-10', $5::jsonb, NULL, $6::jsonb, $7)::text AS v`, [
    randomUUID(), c.p.customer, o.cheque ? 'cheque' : 'transfer', amount, instrument(o.cheque),
    JSON.stringify(o.inv ? [{ document_id: o.inv, amount_centimes: amount }] : []), o.cheque ? null : c.bank]);
const paidOut = (c: Co, amount = 120000, cheque?: string): Promise<string> =>
  val(c.as('finance'), `SELECT app.record_supplier_payment_once($1, $2, $3::app.payment_method, $4, '2025-03-10', $5::jsonb, NULL, '[]'::jsonb, $6)::text AS v`,
    [randomUUID(), c.p.supplier, cheque ? 'cheque' : 'transfer', amount, instrument(cheque), c.bank]);
async function expense(c: Co, amount = 24000): Promise<string> {
  const fields = JSON.stringify({ total_centimes: amount, vat_centimes: 0, vat_rate_bp: 0, expense_date: '2025-03-10', paid_from: 'bank', bank_account_id: c.bank, category_id: c.category });
  const { bank_account_id: _bank, ...proposed } = JSON.parse(fields) as Record<string, unknown>;
  const id = await val<string>(c.as('admin'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', JSON.stringify(proposed)]);
  await val(c.as('admin'), 'SELECT app.confirm_expense_once($1, $2, $3::jsonb)::text AS v', [randomUUID(), id, fields]);
  return id;
}
/** Money given back by transfer, out of a payment used on no invoice. */
const refund = (c: Co, amount = 60000): Promise<string> =>
  val(c.as('finance'), `SELECT app.record_customer_refund_once($1, $2, NULL, 'transfer', $3, '2025-03-12', NULL, $4, NULL)::text AS v`, [randomUUID(), c.p.customer, amount, c.bank]);

/** A balanced statement of March 2025 with these lines; answers the line ids. */
async function lines(c: Co, rows: [day: string, label: string, amount: number][]): Promise<string[]> {
  let balance = 90000000;
  const grid = rows.map(([day, label, amount]) => [day, label, String(amount), String((balance += amount))]);
  const sheet = await val<string>(c.as('owner'), `SELECT app.bank_statement_grid_once($1, $2, '2025-03-01', '2025-03-31', 90000000, $3, $4)::text AS v`,
    [randomUUID(), c.bank, balance, JSON.stringify(grid)]);
  return (await t.asUser(c.as('owner'), (q) => q<{ id: string }>('SELECT id FROM app.bank_lines($1)', [sheet]))).map((r) => r.id);
}
const CONFIRM = 'SELECT app.bank_confirm_once($1, $2, $3)::text AS v';
const item = (kind: string, id: string, amount: number, action = 'link') => JSON.stringify([{ kind, id, amount: String(amount), action }]);
const match = (c: Co, line: string, kind: string, id: string, amount: number, action = 'link') =>
  val(c.as('finance'), CONFIRM, [randomUUID(), line, item(kind, id, amount, action)]);
async function undo(c: Co, line: string): Promise<void> {
  const [m] = await t.asUser(c.as('owner'), (q) => q<{ id: string }>('SELECT id FROM app.bank_line_matches($1)', [line]));
  await val(c.as('finance'), 'SELECT app.bank_undo_once($1, $2)::text AS v', [randomUUID(), m!.id]);
}
const setStatus = (c: Co, direction: 'in' | 'out', id: string, status = 'cancelled', on = '2025-03-20', who = c.as('finance')) =>
  val(who, 'SELECT app.set_payment_status_once($1, $2, $3, $4::app.payment_status, $5::date)::text AS v', [randomUUID(), id, direction, status, on]);
const cancelExpense = (c: Co, id: string, who = c.as('finance')) => val(who, `SELECT app.cancel_expense_once($1, $2, 'Doublon')::text AS v`, [randomUUID(), id]);
const cancelRefund = (c: Co, id: string, who = c.as('finance')) => val(who, `SELECT app.cancel_customer_refund_once($1, $2, '2025-03-20', 'Doublon')::text AS v`, [randomUUID(), id]);
const refundLive = async (id: string): Promise<boolean> =>
  (await t.asAdmin((q) => q<{ v: boolean }>('SELECT cancelled_at IS NULL AS v FROM customer_refunds WHERE id = $1', [id])))[0]!.v;
const statusOf = async (table: 'payments' | 'expenses', id: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ v: string }>(`SELECT status::text AS v FROM ${table} WHERE id = $1`, [id])))[0]!.v;

/** A person who may record and cancel, but does not see the bank. */
async function withoutBank(c: Co): Promise<UserCtx> {
  await t.asUser(c.as('owner'), async (q) => {
    const [r] = await q<{ id: string }>(`SELECT app.create_role('Règlements', NULL, false) AS id`);
    await q('SELECT app.set_role_permissions($1, $2::text[])', [r!.id, ['payments.record', 'supplier_payments.record', 'expenses.confirm']]);
    await q('SELECT app.set_member_role($1, $2)', [c.co.userIds.rh, r!.id]);
  });
  expect(await val(c.as('rh'), `SELECT app.has_permission('bank.view') AS v`)).toBe(false);
  return c.as('rh');
}

describe('cancelling what the bank statement confirms', () => {
  it('a customer transfer: refused while matched (the invoice stays paid, the books too), possible once the match is undone', async () => {
    const c = await company();
    await ledgerOn(t, c.co.companyId);
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100000)], '2025-03-03');
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const id = await paidIn(c, 120000, { inv });
    const [line] = await lines(c, [['2025-03-11', 'VIR CLIENT', 120000]]);
    await match(c, line!, 'payment', id, 120000);
    const live = async () => (await t.asAdmin((q) => q('SELECT 1 FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [id]))).length;

    await expect(setStatus(c, 'in', id)).rejects.toThrow('bank_matched');
    expect([await statusOf('payments', id), await live()]).toEqual(['cleared', 1]);
    await undo(c, line!);
    await setStatus(c, 'in', id);
    expect([await statusOf('payments', id), await live()]).toEqual(['cancelled', 0]);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('a supplier transfer, also when only a part of it is matched', async () => {
    const c = await company();
    const id = await paidOut(c);
    const [line] = await lines(c, [['2025-03-11', 'VIR FOURNISSEUR', -50000]]);
    await match(c, line!, 'payment', id, 50000);
    await expect(setStatus(c, 'out', id)).rejects.toThrow('bank_matched');
    await undo(c, line!);
    await setStatus(c, 'out', id);
    expect(await statusOf('payments', id)).toBe('cancelled');
  });

  it('an expense paid by the bank', async () => {
    const c = await company();
    const id = await expense(c);
    const [line] = await lines(c, [['2025-03-11', 'PRLV PEAGE', -24000]]);
    await match(c, line!, 'expense', id, 24000);
    await expect(cancelExpense(c, id)).rejects.toThrow('bank_matched');
    expect(await statusOf('expenses', id)).toBe('confirmed');
    await undo(c, line!);
    await cancelExpense(c, id);
    expect(await statusOf('expenses', id)).toBe('cancelled');
  });

  it('a cheque still in hand, matched in part', async () => {
    const c = await company();
    const id = await paidIn(c, 120000, { cheque: 'CX1' });
    const [line] = await lines(c, [['2025-03-11', 'REMISE', 50000]]);
    await match(c, line!, 'payment', id, 50000);
    await expect(setStatus(c, 'in', id)).rejects.toThrow('bank_matched');
    await undo(c, line!);
    await setStatus(c, 'in', id);
  });

  it('refused as well for someone who may cancel but not see the bank', async () => {
    const c = await company();
    const who = await withoutBank(c);
    const [paid, spent, free] = [await paidIn(c), await expense(c), await paidIn(c)];
    const [one, two] = await lines(c, [['2025-03-11', 'VIR CLIENT', 120000], ['2025-03-12', 'PRLV PEAGE', -24000]]);
    await match(c, one!, 'payment', paid, 120000);
    await match(c, two!, 'expense', spent, 24000);
    await expect(setStatus(c, 'in', paid, 'cancelled', '2025-03-20', who)).rejects.toThrow('bank_matched');
    await expect(cancelExpense(c, spent, who)).rejects.toThrow('bank_matched');
    await setStatus(c, 'in', free, 'cancelled', '2025-03-20', who); // nothing matched: as before
  });

  it('another company is not touched: it cancels its own, and cannot reach this one', async () => {
    const [a, b] = [await company(), await company()];
    const [mine, theirs, spent] = [await paidIn(a), await paidIn(b), await expense(b)];
    const [line] = await lines(a, [['2025-03-11', 'VIR CLIENT', 120000]]);
    await match(a, line!, 'payment', mine, 120000);
    await setStatus(b, 'in', theirs);
    await cancelExpense(b, spent);
    await expect(setStatus(b, 'in', mine)).rejects.toThrow('not_found');
    await expect(setStatus(a, 'in', mine)).rejects.toThrow('bank_matched');
  });
});

describe('a customer refund', () => {
  it('matched: the same answer with and without the right to see the bank; possible once the match is undone', async () => {
    const c = await company();
    const who = await withoutBank(c);
    await paidIn(c, 240000);
    const [one, two, free] = [await refund(c), await refund(c), await refund(c)];
    const [first, second] = await lines(c, [['2025-03-13', 'VIR EMIS 1', -60000], ['2025-03-14', 'VIR EMIS 2', -60000]]);
    await match(c, first!, 'customer_refund', one, 60000);
    await match(c, second!, 'customer_refund', two, 60000);
    await expect(cancelRefund(c, one)).rejects.toThrow('refund_matched');
    await expect(cancelRefund(c, one, who)).rejects.toThrow('refund_matched');
    expect(await refundLive(one)).toBe(true);
    await cancelRefund(c, free, who); // nothing matched
    await undo(c, first!);
    await cancelRefund(c, one, who);
    expect([await refundLive(one), await refundLive(two)]).toEqual([false, true]);
  });

  it('another company cancels its own, and cannot reach this one', async () => {
    const [a, b] = [await company(), await company()];
    const who = await withoutBank(b);
    await paidIn(a);
    await paidIn(b);
    const [mine, theirs] = [await refund(a), await refund(b)];
    const [line] = await lines(a, [['2025-03-13', 'VIR EMIS', -60000]]);
    await match(a, line!, 'customer_refund', mine, 60000);
    await expect(cancelRefund(b, mine, who)).rejects.toThrow('not_found');
    await cancelRefund(b, theirs, who);
    expect([await refundLive(mine), await refundLive(theirs)]).toEqual([true, false]);
  });
});

describe('a cheque the bank returns still goes through', () => {
  it('received: the credit line is matched, then the return line confirms the bounce', async () => {
    const c = await company();
    const id = await paidIn(c, 120000, { cheque: 'CX7' });
    const [credit, back] = await lines(c, [['2025-03-11', 'REMISE CX7', 120000], ['2025-03-14', 'REJET CX7', -120000]]);
    await match(c, credit!, 'payment', id, 120000, 'clear');
    await match(c, back!, 'payment', id, 120000, 'bounce');
    expect(await statusOf('payments', id)).toBe('bounced');
  });

  it('issued to a supplier: the same, on the other side', async () => {
    const c = await company();
    const id = await paidOut(c, 120000, 'CX8');
    const [debit, back] = await lines(c, [['2025-03-11', 'CHQ CX8', -120000], ['2025-03-14', 'REJET CX8', 120000]]);
    await match(c, debit!, 'payment', id, 120000, 'clear');
    await match(c, back!, 'payment', id, 120000, 'bounce');
    expect(await statusOf('payments', id)).toBe('bounced');
  });

  it('recorded by hand while its credit line is matched', async () => {
    const c = await company();
    const id = await paidIn(c, 120000, { cheque: 'CX9' });
    const [credit] = await lines(c, [['2025-03-11', 'REMISE CX9', 120000]]);
    await match(c, credit!, 'payment', id, 120000, 'clear');
    await setStatus(c, 'in', id, 'bounced');
    expect(await statusOf('payments', id)).toBe('bounced');
  });
});

// PGlite has one connection: the race needs a real PostgreSQL (CI).
describe.skipIf(!process.env.TEST_DATABASE_URL)('one person matches while another cancels (real Postgres)', () => {
  let c: Co;
  let c1: Db;
  let c2: Db;
  let pid2: number;
  let sheet: string[];
  const ROUNDS = 6;
  beforeAll(async () => {
    c = await company();
    sheet = await lines(c, Array.from({ length: 3 * (ROUNDS + 2) }, (_, i) => [`2025-03-${10 + Math.floor(i / 2)}`, `PRLV ${i}`, -24000]));
    await paidIn(c, 24000 * (ROUNDS + 2)); // what the refunds are taken from
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]!.p);
  }, 60_000);
  afterAll(async () => { await c1?.close(); await c2?.close(); });

  async function begin(conn: Db, role: 'admin' | 'finance'): Promise<void> {
    await conn.exec('BEGIN');
    await conn.exec('SET LOCAL ROLE app_user');
    await conn.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)`, [c.co.userIds[role], c.co.companyId]);
  }
  const settle = (conn: Db, call: Promise<unknown>): Promise<string> => call.then(
    async () => { await conn.exec('COMMIT'); return 'ok'; },
    async (e: unknown) => { await conn.exec('ROLLBACK'); return e instanceof Error ? e.message : String(e); });
  /** `first` holds its locks, `second` must wait for it, then `first` commits: how the second one ends. */
  async function inOrder(first: (conn: Db) => Promise<unknown>, second: (conn: Db) => Promise<unknown>): Promise<string> {
    await begin(c1, 'admin');
    await begin(c2, 'finance');
    await first(c1);
    const waiting = settle(c2, second(c2));
    for (let i = 0; ; i++) {
      const [row] = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid2]);
      if (row?.w === 'Lock') break;
      if (i > 500) throw new Error('the second one never waited');
      await new Promise((r) => setTimeout(r, 10));
    }
    await c1.exec('COMMIT');
    return waiting;
  }

  const kinds = {
    payment: { make: () => paidOut(c, 24000), target: 'payment', late: 'invalid_transition', refused: 'bank_matched',
      cancel: (x: Db, id: string) => x.query(`SELECT app.set_payment_status_once($1, $2, 'out', 'cancelled', '2025-03-20')`, [randomUUID(), id]) },
    expense: { make: () => expense(c), target: 'expense', late: 'not_found', refused: 'bank_matched',
      cancel: (x: Db, id: string) => x.query(`SELECT app.cancel_expense_once($1, $2, 'Doublon')`, [randomUUID(), id]) },
    refund: { make: () => refund(c, 24000), target: 'customer_refund', late: 'not_found', refused: 'refund_matched',
      cancel: (x: Db, id: string) => x.query(`SELECT app.cancel_customer_refund_once($1, $2, '2025-03-20', 'Doublon')`, [randomUUID(), id]) },
  };
  it.each(['payment', 'expense', 'refund'] as const)('%s: whoever is second waits, then is refused; a free race never ends in both, nor in a deadlock', async (kind) => {
    const { make, target, late, refused, cancel } = kinds[kind];
    const own = sheet.splice(0, ROUNDS + 2);
    const confirm = (x: Db, i: number, id: string) => x.query(CONFIRM, [randomUUID(), own[i], item(target, id, 24000)]);

    const one = await make();
    expect(await inOrder((x) => confirm(x, 0, one), (x) => cancel(x, one))).toBe(refused);
    const two = await make();
    expect(await inOrder((x) => cancel(x, two), (x) => confirm(x, 1, two))).toBe(late);

    for (let i = 0; i < ROUNDS; i++) {
      const id = await make();
      await begin(c1, 'admin');
      await begin(c2, 'finance');
      const ends = await Promise.all([settle(c1, confirm(c1, i + 2, id)), settle(c2, cancel(c2, id))]);
      expect([['ok', refused], [late, 'ok']]).toContainEqual(ends);
    }
  }, 60_000);
});
