import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
const owner = (c: Awaited<ReturnType<typeof seedCompany>>): UserCtx => ({
  companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId,
});
const admin = <T extends object>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const run = (c: UserCtx, sql: string, params: unknown[], today = '2026-10-01') =>
  t.asUser(c, async (q) => {
    await q("SELECT set_config('test.cash_reference_day', $1, true)", [today]);
    return (await q<{ v: string }>(sql, params))[0]!.v;
  });

beforeAll(async () => {
  t = await createTestDb();
  // Drive the real counting and close functions on fixed dates in this test database only.
  await t.db.exec(`CREATE OR REPLACE FUNCTION app.today() RETURNS date
    LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
      SELECT coalesce(nullif(current_setting('test.cash_reference_day', true), '')::date,
                      (now() AT TIME ZONE 'Africa/Casablanca')::date)
    $$`);
});
afterAll(async () => { await t?.db.close(); });

const box = (c: UserCtx, name: string) => run(c, 'SELECT app.create_cash_register($1, NULL)::text AS v', [name]);
const activate = (c: UserCtx) => run(c, "SELECT app.ledger_activate_once($1, '2025-03-01', true)::text AS v", [randomUUID()]);
const bootstrap = (c: UserCtx) => t.asUser(c, (q) => q("SELECT app.set_company_cost_basis('ht')"));
const observe = (c: UserCtx, r: string, amount: number, day: string) =>
  run(c, 'SELECT app.count_cash_once($1, $2, $3)::text AS v', [randomUUID(), r, amount], day);
const explain = (c: UserCtx, count: string, lines: object[], event = randomUUID(), day = '2025-03-21') =>
  run(c, "SELECT app.post_ledger_entry_once($1, 'OD', $2::date, 'Pièce justificative', NULL, $3::jsonb, $4)::text AS v",
    [event, day, JSON.stringify(lines), count]);
const monthLock = (c: UserCtx, year: number, month: number) =>
  run(c, 'SELECT app.lock_period_once($1, $2, $3)::text AS v', [randomUUID(), year, month]);
const yearId = async (c: UserCtx, start: string) =>
  (await admin<{ id: string }>('SELECT id::text FROM fiscal_years WHERE company_id = $1 AND start_date = $2::date', [c.companyId, start]))[0]!.id;
const yearClose = (c: UserCtx, year: string, event = randomUUID()) =>
  run(c, 'SELECT app.close_fiscal_year_once($1, $2)::text AS v', [event, year]);
const yearReopen = (c: UserCtx, year: string) =>
  run(c, "SELECT app.reopen_fiscal_year_once($1, $2, 'Correction')::text AS v", [randomUUID(), year]);

type Line = { code: string; debit: string; credit: string; number: number | null; reverses: string | null };
const postings = (c: UserCtx, source: string, id: string) => admin<Line>(`
  SELECT a.code, l.debit_centimes::text AS debit, l.credit_centimes::text AS credit, e.number, e.reverses_id::text AS reverses
    FROM ledger_entries e JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
    JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
   WHERE e.company_id = $1 AND (e.source_type = $2 AND e.source_id = $3 OR e.reverses_id IN (
     SELECT k.id FROM ledger_entries k WHERE k.company_id = $1 AND k.source_type = $2 AND k.source_id = $3))
   ORDER BY e.seq, l.line_no`, [c.companyId, source, id]);
const pair = (debit: string, credit: string, amount: number) => [
  expect.objectContaining({ code: debit, debit: String(amount), credit: '0' }),
  expect.objectContaining({ code: credit, debit: '0', credit: String(amount) }),
];

it('replays the cash observation on activation and closes an unexplained surplus once', async () => {
  const c = owner(await seedCompany(t, 'Surplus CAI-01'));
  await bootstrap(c);
  const register = await box(c, 'Première caisse');
  const count = await observe(c, register, 3500, '2025-03-18');
  expect(await postings(c, 'cash_movement', count)).toEqual([]);
  await activate(c);
  expect(await postings(c, 'cash_movement', count)).toEqual(pair('5161', '4497', 3500));
  await monthLock(c, 2025, 3);
  expect(await postings(c, 'cash_count_close', count)).toEqual([]);
  const supported = await explain(c, count, [
    { account: '4497', debit: 300 }, { account: '4488', credit: 300 },
  ], randomUUID(), '2025-04-21');
  await monthLock(c, 2025, 4);
  await run(c, "SELECT app.reverse_ledger_entry_once($1,$2,'2025-05-01','Justificatif annulé')::text AS v", [randomUUID(), supported]);
  for (let month = 5; month <= 12; month += 1) await monthLock(c, 2025, month);
  const event = randomUUID();
  const year = await yearId(c, '2025-01-01');
  const closedId = await yearClose(c, year, event);
  expect(await yearClose(c, year, event)).toBe(closedId);
  const closed = await postings(c, 'cash_count_close', count);
  expect(closed).toEqual(pair('4497', '7589', 3500));
  expect(closed.every((l) => l.number !== null)).toBe(true);
  expect(await postings(c, 'year_close', year)).toEqual(expect.arrayContaining(pair('7589', '1191', 3500)));
  await expectLedgerClean(t, c);
});

it('carries open counts across month locks and reclassifies only the residual at non-January year close', async () => {
  const c = owner(await seedCompany(t, 'Mali CAI-01'));
  const other = owner(await seedCompany(t, 'Autre société CAI-01'));
  await bootstrap(c);
  await bootstrap(other);
  await run(c, `SELECT app.save_ledger_settings('{"fiscal_start_month":3}'::jsonb)::text AS v`, []);
  await activate(c);
  await activate(other);
  const first = await box(c, 'Première caisse');
  const second = await box(c, 'Seconde caisse');
  for (const r of [first, second]) {
    await run(c, "SELECT app.post_cash_movement_once($1, $2, 'from_bank', 10000, '2025-03-03', NULL)::text AS v", [randomUUID(), r]);
  }
  const partial = await observe(c, first, 7000, '2025-03-10');
  const explained = await observe(c, second, 8000, '2025-03-11');
  expect(await postings(c, 'cash_movement', partial)).toEqual(pair('3497', '5161', 3000));
  const lines = (amount: number) => [{ account: '3488', debit: amount }, { account: '3497', credit: amount }];
  await expect(explain(other, partial, lines(1))).rejects.toThrow('not_found');
  await monthLock(c, 2025, 3);
  expect(await postings(c, 'cash_count_close', partial)).toEqual([]);
  const april = '2025-04-21';
  const replay = randomUUID();
  const settled = await explain(c, partial, lines(1200), replay, april);
  expect(await explain(c, partial, lines(1200), replay, april)).toBe(settled);
  await expect(explain(c, explained, lines(1200), replay, april)).rejects.toThrow('invalid_event');
  await expect(explain(c, partial, lines(1801), randomUUID(), april)).rejects.toThrow('invalid_amount');
  await explain(c, explained, lines(2000), randomUUID(), april);
  const nextYearCount = await observe(c, first, 7500, '2026-03-11');
  await expect(explain(c, partial, lines(1), randomUUID(), '2026-03-11')).rejects.toThrow('invalid_transition');
  await run(c, "SELECT app.post_ledger_entry_once($1,'OD','2025-04-20','Autre opération',$2,$3::jsonb)::text AS v",
    [randomUUID(), partial, JSON.stringify(lines(600))]);
  for (let month = 4; month <= 12; month += 1) await monthLock(c, 2025, month);
  await monthLock(c, 2026, 1);
  await monthLock(c, 2026, 2);
  const year = await yearId(c, '2025-03-01');
  await yearClose(c, year);
  expect(await postings(c, 'cash_count_close', nextYearCount)).toEqual([]);
  expect(await postings(c, 'cash_count_close', partial)).toEqual(pair('6589', '3497', 1800));
  expect(await postings(c, 'year_close', year)).toEqual(expect.arrayContaining(pair('1199', '6589', 1800)));
  expect(await postings(c, 'cash_count_close', explained)).toEqual([]);
  await expect(explain(c, partial, lines(1), randomUUID(), '2026-03-01')).rejects.toThrow('invalid_transition');
  await expect(run(c, "SELECT app.reverse_ledger_entry_once($1,$2,'2026-03-01','correctif')::text AS v", [randomUUID(), settled]))
    .rejects.toThrow('invalid_transition');
  await expectLedgerClean(t, c);

  await yearReopen(c, year);
  const unlocked = await postings(c, 'cash_count_close', partial);
  expect(unlocked).toEqual([...pair('6589', '3497', 1800), ...pair('3497', '6589', 1800).reverse()]);
  expect(unlocked[2]?.reverses).toBeTruthy();
  await run(c, "SELECT app.unlock_period_once($1, 2026, 2, 'Correction')::text AS v", [randomUUID()]);
  await explain(c, partial, lines(500), randomUUID(), '2026-02-27');
  await monthLock(c, 2026, 2);
  await yearClose(c, year);
  expect((await postings(c, 'cash_count_close', partial)).slice(-2)).toEqual(pair('6589', '3497', 1300));
  expect(await admin(`
    SELECT code, is_non_deductible FROM ledger_accounts WHERE company_id=$1 AND code IN ('34551','34552','6589','7589') ORDER BY code
  `, [c.companyId])).toEqual([
    { code: '34551', is_non_deductible: false }, { code: '34552', is_non_deductible: false },
    { code: '6589', is_non_deductible: true }, { code: '7589', is_non_deductible: false },
  ]);
  await expectLedgerClean(t, c);
});
