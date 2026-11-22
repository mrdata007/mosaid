// Ledger plan Task 16 (0242, REVIEW STOP: money): the expense and cash ops that had no API.
//   expenses.list / get (expenses.view), expenses.confirm / reject / cancel (expenses.confirm),
//   cash.move / count / create_register (main 0400) / bank_balance_set (cash.manage), PIN on the writes.
//   Each write: the right role works; the wrong role -> 403 forbidden_role; same clientEventId again
//   -> the same id, nothing written twice; other content on that id -> 400 invalid_event.
// Hand-computed: opening 100000; expense 24000 in cash -> 76000; counted 75500 -> -500 -> 75500.
// Test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let G: InvoicingCo; // ledger on (Task 6)
let X: InvoicingCo; // ledger on, box and category made after go-live (Task 5 expense test)
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let reg = '';
let category = '';
let pinFresh = true;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: pinFresh ? new Date() : null } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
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
async function n(sql: string, params: unknown[] = []): Promise<number> {
  return (await t.asAdmin((q) => q<{ n: number }>(sql, params)))[0]!.n;
}
async function balance(register: string): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ b: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS b FROM cash_movements WHERE register_id = $1', [register]),
  );
  return Number(rows[0]!.b);
}
const admin = () => tok(L, 'admin');
const office = () => tok(L, 'office');

/** A proposed expense (the photo flow is the database's: propose_expense as the driver). */
async function proposed(total = 24000): Promise<string> {
  const rows = await t.asUser({ userId: L.co.userIds.driver, companyId: L.co.companyId }, (q) =>
    q<{ id: string }>('SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS id', [
      randomUUID(),
      'test/ticket.jpg',
      JSON.stringify({ total_centimes: total }),
    ]),
  );
  return rows[0]!.id;
}
const FIELDS = () => ({ totalCentimes: 24000, vatCentimes: 4000, vatRateBp: 2000, expenseDate: '2026-10-01', paidFrom: 'cash', cashRegisterId: reg, categoryId: category });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier EC-L', { live: true });
  B = await seedInvoicing(t, 'Atelier EC-B', { live: true });
  G = await seedInvoicing(t, 'Atelier EC-G', { live: true });
  X = await seedInvoicing(t, 'Atelier EC-X', { live: true });
  await ledgerOn(t, G.co.companyId);
  await ledgerOn(t, X.co.companyId);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  reg = (await data<{ id: string }>('cash.create_register', admin(), { clientEventId: randomUUID(), name: 'Caisse' })).id;
  await data('cash.move', admin(), { clientEventId: randomUUID(), registerId: reg, kind: 'opening', amountCentimes: 100000, occurredOn: '2026-09-01' });
  category = (
    await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'icons/fuel.svg') RETURNING id::text AS id`, [L.co.companyId]),
    )
  )[0]!.id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('expenses.*', () => {
  it('refuses an unmapped category with the ledger off, then confirms after setup and replays only once', async () => {
    const id = await proposed();
    const ev = randomUUID();
    const before = await balance(reg);
    const body = { clientEventId: ev, expenseId: id, fields: FIELDS() };
    expect(await op('expenses.confirm', admin(), body))
      .toEqual({ status: 409, body: { code: 'expense_category_account_required' } });
    expect(await balance(reg)).toBe(before);
    expect(await data('expenses.get', admin(), { id })).toMatchObject({ status: 'proposed', number: null });
    const accountId = (await t.asAdmin((q) => q<{ id: string }>(
      "SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '6145'", [L.co.companyId],
    )))[0]!.id;
    await data('ledger.rule_save', tok(L, 'owner'), { key: 'expense_default', scopeType: 'expense_category', scopeId: category, accountId });

    const a = await data<{ id: string }>('expenses.confirm', admin(), body);
    expect(a.id).toBe(id);
    expect(await balance(reg)).toBe(before - 24000);
    const b = await data<{ id: string }>('expenses.confirm', admin(), { clientEventId: ev, expenseId: id, fields: FIELDS() });
    expect(b.id).toBe(id);
    expect(await balance(reg)).toBe(before - 24000);
    const other = await op('expenses.confirm', admin(), { clientEventId: ev, expenseId: id, fields: { ...FIELDS(), totalCentimes: 24001 } });
    expect(other.status).toBe(400);
    expect(other.body.code).toBe('invalid_event');
  });

  it('confirm: wrong role (office) -> 403 forbidden_role; a confirmed one again -> already_decided; no PIN -> refused', async () => {
    const id = await proposed();
    const wrong = await op('expenses.confirm', office(), { clientEventId: randomUUID(), expenseId: id, fields: FIELDS() });
    expect(wrong.status).toBe(403);
    expect(wrong.body.code).toBe('forbidden_role');
    pinFresh = false;
    const nopin = await op('expenses.confirm', admin(), { clientEventId: randomUUID(), expenseId: id, fields: FIELDS() });
    pinFresh = true;
    expect(nopin.status).not.toBe(200);
    expect(await n(`SELECT count(*)::int AS n FROM expenses WHERE id = $1 AND status = 'proposed'`, [id])).toBe(1);
    await data('expenses.confirm', admin(), { clientEventId: randomUUID(), expenseId: id, fields: FIELDS() });
    const again = await op('expenses.confirm', admin(), { clientEventId: randomUUID(), expenseId: id, fields: FIELDS() });
    expect(again.body.code).toBe('already_decided');
  });

  it('reject: a proposal becomes rejected; office -> forbidden_role; again -> already_decided', async () => {
    const id = await proposed();
    const wrong = await op('expenses.reject', office(), { expenseId: id });
    expect(wrong.body.code).toBe('forbidden_role');
    expect(await data('expenses.reject', admin(), { expenseId: id })).toEqual({ ok: true });
    expect(await n(`SELECT count(*)::int AS n FROM expenses WHERE id = $1 AND status = 'rejected'`, [id])).toBe(1);
    expect((await op('expenses.reject', admin(), { expenseId: id })).body.code).toBe('already_decided');
  });

  it('reject: without a fresh PIN -> 401 pin_required and nothing changes; with the PIN it works', async () => {
    const id = await proposed();
    pinFresh = false;
    const r = await op('expenses.reject', admin(), { expenseId: id });
    pinFresh = true;
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('pin_required');
    expect(await n(`SELECT count(*)::int AS n FROM expenses WHERE id = $1 AND status = 'proposed'`, [id])).toBe(1);
    expect(await data('expenses.reject', admin(), { expenseId: id })).toEqual({ ok: true });
  });

  it('cancel: reverses the cash once; replay -> same id; wrong role; a proposal cannot be cancelled', async () => {
    const id = await proposed();
    await data('expenses.confirm', admin(), { clientEventId: randomUUID(), expenseId: id, fields: FIELDS() });
    const before = await balance(reg);
    const ev = randomUUID();
    const a = await data<{ id: string }>('expenses.cancel', admin(), { clientEventId: ev, expenseId: id, reason: 'doublon' });
    const b = await data<{ id: string }>('expenses.cancel', admin(), { clientEventId: ev, expenseId: id, reason: 'doublon' });
    expect(a.id).toBe(id);
    expect(b.id).toBe(id);
    expect(await balance(reg)).toBe(before + 24000);
    expect((await op('expenses.cancel', admin(), { clientEventId: ev, expenseId: id, reason: 'autre' })).body.code).toBe('invalid_event');
    expect((await op('expenses.cancel', office(), { clientEventId: randomUUID(), expenseId: id, reason: 'x' })).body.code).toBe('forbidden_role');
    const p = await proposed();
    expect((await op('expenses.cancel', admin(), { clientEventId: randomUUID(), expenseId: p, reason: 'x' })).body.code).toBe('invalid_transition');
  });

  it('list / get: admin reads rows with the category name; filter by status; another company sees nothing / 404; office (no expenses.view) refused', async () => {
    const id = await proposed(777);
    const all = await data<{ id: string; status: string; categoryName: string | null }[]>('expenses.list', admin(), {});
    expect(all.some((e) => e.id === id && e.status === 'proposed')).toBe(true);
    expect(all.some((e) => e.status === 'confirmed' && e.categoryName === 'Carburant')).toBe(true);
    const confirmed = await data<{ status: string }[]>('expenses.list', admin(), { status: 'confirmed', limit: 5 });
    expect(confirmed.length).toBeGreaterThan(0);
    expect(confirmed.length).toBeLessThanOrEqual(5);
    expect(confirmed.every((e) => e.status === 'confirmed')).toBe(true);
    const one = await data<{ id: string; totalCentimes: number }>('expenses.get', admin(), { id });
    expect(one).toMatchObject({ id, totalCentimes: 777 });
    expect(await data('expenses.list', tok(B, 'admin'), {})).toEqual([]);
    expect((await op('expenses.get', tok(B, 'admin'), { id })).status).toBe(404);
    expect((await op('expenses.list', tok(L, 'worker'), {})).body.code).toBe('forbidden_role');
  });

  it('list: empty company -> [] (empty state)', async () => {
    expect(await data('expenses.list', tok(B, 'owner'), {})).toEqual([]);
  });
});

describe('cash.*', () => {
  it('register_create: replay -> same register, one row; other name -> invalid_event; office -> forbidden_role', async () => {
    const ev = randomUUID();
    const a = await data<{ id: string }>('cash.create_register', admin(), { clientEventId: ev, name: 'Caisse chantier' });
    const b = await data<{ id: string }>('cash.create_register', admin(), { clientEventId: ev, name: 'Caisse chantier' });
    expect(b.id).toBe(a.id);
    expect(await n(`SELECT count(*)::int AS n FROM cash_registers WHERE name = 'Caisse chantier' AND company_id = $1`, [L.co.companyId])).toBe(1);
    expect((await op('cash.create_register', admin(), { clientEventId: ev, name: 'Autre' })).body.code).toBe('invalid_event');
    expect((await op('cash.create_register', office(), { clientEventId: randomUUID(), name: 'X' })).body.code).toBe('forbidden_role');
  });

  it('move: to_bank once on replay; wrong role; insufficient cash -> 409', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, registerId: reg, kind: 'to_bank', amountCentimes: 10000, occurredOn: '2026-10-02' };
    const before = await balance(reg);
    const a = await data<{ id: string }>('cash.move', admin(), body);
    const b = await data<{ id: string }>('cash.move', admin(), body);
    expect(b.id).toBe(a.id);
    expect(await balance(reg)).toBe(before - 10000);
    expect((await op('cash.move', admin(), { ...body, amountCentimes: 10001 })).body.code).toBe('invalid_event');
    expect((await op('cash.move', office(), { ...body, clientEventId: randomUUID() })).body.code).toBe('forbidden_role');
    const big = await op('cash.move', admin(), { ...body, clientEventId: randomUUID(), amountCentimes: 99999999 });
    expect(big.body.code).toBe('insufficient_cash');
  });

  it('count: a difference writes the adjustment (id = that movement), no difference writes nothing (id = the register)', async () => {
    const r = (await data<{ id: string }>('cash.create_register', admin(), { clientEventId: randomUUID(), name: 'Caisse comptage' })).id;
    await data('cash.move', admin(), { clientEventId: randomUUID(), registerId: r, kind: 'opening', amountCentimes: 76000, occurredOn: '2026-09-01' });
    const ev = randomUUID();
    const a = await data<{ id: string }>('cash.count', admin(), { clientEventId: ev, registerId: r, countedCentimes: 75500 });
    const b = await data<{ id: string }>('cash.count', admin(), { clientEventId: ev, registerId: r, countedCentimes: 75500 });
    expect(b.id).toBe(a.id);
    expect(a.id).not.toBe(r);
    expect(await balance(r)).toBe(75500);
    expect(await n(`SELECT count(*)::int AS n FROM cash_movements WHERE id = $1 AND kind = 'count_adjustment'`, [a.id])).toBe(1);
    const same = await data<{ id: string }>('cash.count', admin(), { clientEventId: randomUUID(), registerId: r, countedCentimes: 75500 });
    expect(same.id).toBe(r);
    expect(await n(`SELECT count(*)::int AS n FROM cash_movements WHERE register_id = $1 AND kind = 'count_adjustment'`, [r])).toBe(1);
    expect((await op('cash.count', office(), { clientEventId: randomUUID(), registerId: r, countedCentimes: 1 })).body.code).toBe('forbidden_role');
  });

  it('bank_balance_set: replay -> same entry, one row; other amount -> invalid_event; office -> forbidden_role', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, asOf: '2026-10-01', amountCentimes: -5000 };
    const a = await data<{ id: string }>('cash.bank_balance_set', admin(), body);
    const b = await data<{ id: string }>('cash.bank_balance_set', admin(), body);
    expect(b.id).toBe(a.id);
    expect(await n('SELECT count(*)::int AS n FROM bank_balance_entries WHERE id = $1', [a.id])).toBe(1);
    expect((await op('cash.bank_balance_set', admin(), { ...body, amountCentimes: 5 })).body.code).toBe('invalid_event');
    expect((await op('cash.bank_balance_set', office(), { ...body, clientEventId: randomUUID() })).body.code).toBe('forbidden_role');
  });
});

// The two ledger assertions of the plan's Task 16 Step 1: the expense one is filled by Task 5 (0234), the cash.count one by Task 6 (0235).
describe('ledger', () => {
  it('an expense confirmed through the op posts its ledger entry (journal CS, Dr the category account, Cr the cash box), then the ledger is clean', async () => {
    // Own company, ledger on first, then the box (opened after go-live: an earlier opening has no carry-in until Task 8).
    const x = (role: Role) => tok(X, role);
    const xreg = (await data<{ id: string }>('cash.create_register', x('admin'), { clientEventId: randomUUID(), name: 'Caisse X' })).id;
    await data('cash.move', x('admin'), { clientEventId: randomUUID(), registerId: xreg, kind: 'opening', amountCentimes: 100000, occurredOn: '2026-09-01' });
    const xcat = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Carburant', 'icons/fuel.svg') RETURNING id::text AS id`, [X.co.companyId]),
      )
    )[0]!.id;
    const id = (
      await t.asUser({ userId: X.co.userIds.driver, companyId: X.co.companyId }, (q) =>
        q<{ id: string }>('SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS id', [randomUUID(), 'test/ticket.jpg', JSON.stringify({ total_centimes: 24000 })]),
      )
    )[0]!.id;
    const body = {
      clientEventId: randomUUID(),
      expenseId: id,
      fields: { totalCentimes: 24000, vatCentimes: 4000, vatRateBp: 2000, expenseDate: '2026-10-05', paidFrom: 'cash', cashRegisterId: xreg, categoryId: xcat },
    };
    expect(await op('expenses.confirm', x('admin'), { ...body, fields: { ...body.fields, categoryId: null } }))
      .toEqual({ status: 409, body: { code: 'expense_category_account_required' } });
    expect(await op('expenses.confirm', x('admin'), body))
      .toEqual({ status: 409, body: { code: 'expense_category_account_required' } });
    expect(await balance(xreg)).toBe(100000);
    expect(await n('SELECT count(*)::int AS n FROM ledger_entries WHERE source_id = $1', [id])).toBe(0);
    expect(await data('expenses.get', x('admin'), { id })).toMatchObject({ status: 'proposed', number: null });

    const accountId = (await t.asAdmin((q) => q<{ id: string }>(
      "SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '6145'", [X.co.companyId],
    )))[0]!.id;
    await data('ledger.rule_save', x('owner'), { key: 'expense_default', scopeType: 'expense_category', scopeId: xcat, accountId });
    expect(await data('expenses.confirm', x('admin'), body)).toEqual({ id });
    const lines = await t.asAdmin((q) =>
      q<{ journal: string; day: string; side: string; code: string; amount: string; cash: string | null }>(
        `SELECT j.code AS journal, e.entry_date::text AS day, CASE WHEN l.debit_centimes > 0 THEN 'Dr' ELSE 'Cr' END AS side, a.code,
                greatest(l.debit_centimes, l.credit_centimes)::text AS amount, l.cash_register_id::text AS cash
           FROM ledger_entries e
           JOIN ledger_journals j ON j.id = e.journal_id
           JOIN ledger_lines l ON l.entry_id = e.id
           JOIN ledger_accounts a ON a.id = l.account_id
          WHERE e.company_id = $1 AND e.source_type = 'expense' AND e.source_id = $2 AND e.source_event = 'confirm'
          ORDER BY l.line_no`,
        [X.co.companyId, id],
      ),
    );
    // No supplier on the expense, so its VAT stays in the mapped charge.
    expect(lines.map((l) => `${l.journal} ${l.day} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'CS 2026-10-05 Dr 6145 24000',
      'CS 2026-10-05 Cr 5161 24000',
    ]);
    expect(lines[1]!.cash).toBe(xreg);
    await expectLedgerClean(t, { userId: X.co.userIds.owner, companyId: X.co.companyId });
    const checks = await t.asUser({ userId: X.co.userIds.owner, companyId: X.co.companyId }, (q) =>
      q<{ code: string; diff: string }>('SELECT code, diff_centimes::text AS diff FROM app._ledger_checks_purchases()'),
    );
    expect(checks.filter((c) => c.diff !== '0')).toEqual([]);
  });

  it('cash.count with a difference posts the adjustment entry (shortage -> Dr 3497 / Cr 5161, surplus -> Dr 5161 / Cr 4497), no difference posts nothing; ledger checks stay clean', async () => {
    const g = (role: Role) => tok(G, role);
    const r = (await data<{ id: string }>('cash.create_register', g('admin'), { clientEventId: randomUUID(), name: 'Caisse ledger' })).id;
    await data('cash.move', g('admin'), { clientEventId: randomUUID(), registerId: r, kind: 'opening', amountCentimes: 76000, occurredOn: '2026-09-01' });
    const entryOf = async (movement: string): Promise<string[]> =>
      (
        await t.asAdmin((q) =>
          q<{ txt: string }>(
            `SELECT CASE WHEN l.debit_centimes > 0 THEN 'Dr ' || a.code || ' ' || l.debit_centimes ELSE 'Cr ' || a.code || ' ' || l.credit_centimes END AS txt
               FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
              WHERE e.source_type = 'cash_movement' AND e.source_id = $1`,
            [movement],
          ),
        )
      )
        .map((x) => x.txt)
        .sort();
    const entries = (): Promise<number> => n('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1', [G.co.companyId]);
    const short = await data<{ id: string }>('cash.count', g('admin'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 75500 });
    expect(await entryOf(short.id)).toEqual(['Cr 5161 500', 'Dr 3497 500']);
    const extra = await data<{ id: string }>('cash.count', g('admin'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 75800 });
    expect(await entryOf(extra.id)).toEqual(['Cr 4497 300', 'Dr 5161 300']);
    const before = await entries();
    const same = await data<{ id: string }>('cash.count', g('admin'), { clientEventId: randomUUID(), registerId: r, countedCentimes: 75800 });
    expect(same.id).toBe(r); // no difference: no movement, no entry
    expect(await entries()).toBe(before);
    const checks = await t.asUser({ userId: G.co.userIds.owner, companyId: G.co.companyId }, (q) =>
      q<{ code: string; diff: string }>('SELECT code, diff_centimes::text AS diff FROM app._ledger_checks_treasury(NULL)'),
    );
    expect(checks.find((x) => x.code === `cash:${r}`)!.diff).toBe('0');
    await expectLedgerClean(t, { userId: G.co.userIds.owner, companyId: G.co.companyId });
  });
});
