import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { moneyBankGaps as op, type BankGapBucket, type BankGapReport } from '@erp/contract';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentAccount } from '../../db/test/fixtures/issued-instruments.js';
import { REGISTRY } from '../src/registry/index.js';

let db: TestDb;
const today = '2026-12-16';
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec(readFileSync(new URL('../../db/migrations/1546_finance_bank_gaps.sql', import.meta.url), 'utf8'));
  await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-12-16' $$");
}, 300_000);
afterAll(async () => { await db?.db.close(); });

async function read(who: UserCtx, bucket?: BankGapBucket, page = 1, ai = false, revision?: string) {
  const entry = REGISTRY.get(op.name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    return op.output.parse(entry.map!(await q<Record<string, unknown>>(entry.sql, entry.params(op.input.parse({ bucket, page, revision }) as never))));
  });
}
async function report(c: InvoicingCo, bucket?: BankGapBucket, page = 1, revision?: string): Promise<BankGapReport> {
  const r = await read(c.as('owner'), bucket, page, false, revision);
  if (r.state !== 'ready') throw new Error(r.state);
  return r;
}
async function fixture() {
  const c = await seedInvoicing(db, 'Bank ' + randomUUID());
  await db.db.query('UPDATE companies SET weekly_money_brief=true WHERE id=$1', [c.co.companyId]);
  return c;
}
const one = (c: InvoicingCo, sql: string, args: unknown[]) =>
  db.asUser(c.as('owner'), async q => (await q<{ id: string }>(sql, args))[0]!.id);
const transfer = (c: InvoicingCo, amount: number) =>
  one(c, "SELECT app.record_customer_payment($1,'transfer',$2,'2026-12-04') AS id", [c.p.customer, amount]);
const grid = (c: InvoicingCo, bank: string, day: string, rows: string[][], closing: string, opening = '0') =>
  one(c, 'SELECT app.bank_statement_grid_once($1,$2,$3,$3,$4,$5,$6) AS id',
    [randomUUID(), bank, day, opening, closing, JSON.stringify(rows.map(r => [day, ...r]))]);

it('separates bank matching from invoice allocation, including a split and its undo', async () => {
  const c = await fixture();
  const bank = await instrumentAccount(db, c);
  const a = await transfer(c, 60001);
  const b = await transfer(c, 60001);
  const statement = await grid(c, bank, '2026-12-04', [['PRIVATE', '60001', '60001']], '60001');
  const line = await one(c, 'SELECT id FROM app.bank_lines($1)', [statement]);
  const original = await report(c, 'credit');
  expect(original.rows).toMatchObject([{ id: line, centimes: '60001' }]);
  expect(original.accounts[0]).toMatchObject({ lastReconciled: null, statement: { stale: true, closing: '60001' } });
  expect(JSON.stringify(original)).not.toContain('PRIVATE');
  const split = [{ id: a, amount: '25000' }, { id: b, amount: '35001' }].map(x => ({ ...x, kind: 'payment', action: 'link' }));
  await one(c, 'SELECT app.bank_confirm_once($1,$2,$3) AS id', [randomUUID(), line, JSON.stringify(split)]);
  await grid(c, bank, today, [['DEBIT', '-1001', '59000'], ['CREDIT', '1001', '60001']], '60001', '60001');
  const current = await report(c, 'incoming');
  expect(current.accounts[0]).toMatchObject({ lastReconciled: '2026-12-04', ledgerGap: false,
    statement: { to: today, stale: false, closing: '60001', status: 'balanced' } });
  expect(current.totals).toMatchObject([
    { bucket: 'credit', count: 1, centimes: '1001' }, { bucket: 'debit', count: 1, centimes: '1001' },
    { bucket: 'unallocated', count: 2, centimes: '120002' }, { bucket: 'incoming', count: 2, centimes: '60001' },
  ]);
  expect(current.rows.map(r => r.centimes).sort()).toEqual(['25000', '35001']);
  const match = await one(c, 'SELECT id FROM app.bank_line_matches($1) ORDER BY amount_centimes LIMIT 1', [line]);
  await one(c, 'SELECT app.bank_undo_once($1,$2) AS id', [randomUUID(), match]);
  const undone = await report(c, 'credit');
  expect(undone.accounts[0]?.lastReconciled).toBeNull();
  expect(undone.rows.map(r => r.centimes)).toEqual(['25000', '1001']);
  expect(undone.totals[0]?.centimes).toBe('26001');
}, 120_000);

it('never fabricates a missing statement or exposes another tenant, a restricted role or an AI session', async () => {
  const a = await fixture();
  const b = await fixture();
  await transfer(a, 321);
  expect(await read(a.as('finance'))).toMatchObject({ state: 'ready', totals: [
    { bucket: 'unallocated', centimes: '321' }, { bucket: 'incoming', centimes: '321' },
  ] });
  expect(await report(b)).toMatchObject({ accounts: [], totals: [], rows: [] });
  expect(op.input.safeParse({ companyId: a.co.companyId }).success).toBe(false);
  expect(op.input.safeParse({ page: 0 }).success).toBe(false);
  await expect(read(a.as('worker'))).rejects.toThrow('forbidden_role');
  await expect(read(a.as('owner'), undefined, 1, true)).rejects.toThrow('forbidden_role');
  await db.db.query("INSERT INTO role_permissions(company_id, role_id, permission_code) VALUES ($1,$2,'sites.view')",
    [a.co.companyId, a.co.roleIds.finance]);
  expect(await read(a.as('finance'))).toEqual({ state: 'restricted' });
  await db.db.query("DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code='bank.view'",
    [a.co.companyId, a.co.roleIds.finance]);
  await expect(read(a.as('finance'))).rejects.toThrow('forbidden_role');
  await db.db.query('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [a.co.companyId]);
  expect(await read(a.as('owner'), 'incoming')).toEqual({ state: 'off' });
}, 120_000);

it('drops released draft accounts and assigns each cheque once when the deposit is completed', async () => {
  const c = await fixture();
  const checks: string[] = [];
  for (const [i, amount] of [101, 205].entries()) checks.push(await one(c,
    "SELECT app.record_customer_payment($1,'cheque',$2,'2026-12-01',$3) AS id",
    [c.p.customer, amount, JSON.stringify({ number: 'CHQ-' + i, bank_name: 'Banque essai' })]));
  const bank = await instrumentAccount(db, c);
  const slip = () => one(c, 'SELECT app.save_bank_deposit($1::jsonb) AS id',
    [JSON.stringify({ bank_account_id: bank, payment_ids: checks })]);
  const draft = await slip();
  await db.asUser(c.as('owner'), q => q('SELECT app.cancel_bank_deposit($1)', [draft]));
  const released = await report(c, 'incoming');
  expect(released.rows.map(r => r.bank)).toEqual([null, null]);
  const done = await slip();
  await one(c, "SELECT app.bank_deposit_done_once($1,$2,'2026-12-02') AS id", [randomUUID(), done]);
  const deposited = await report(c, 'incoming');
  expect(deposited.rows.map(r => r.id).sort()).toEqual([...checks].sort());
  expect(deposited.rows.map(r => r.bank)).toEqual(['Compte essai', 'Compte essai']);
  expect(deposited.totals).toMatchObject([{ bucket: 'incoming', count: 2, centimes: '306' }]);
  const statement = await grid(c, bank, '2026-12-03', [['REM', '306', '306']], '306');
  const line = await one(c, 'SELECT id FROM app.bank_lines($1)', [statement]);
  await one(c, 'SELECT app.bank_confirm_once($1,$2,$3) AS id', [randomUUID(), line,
    JSON.stringify([{ kind: 'deposit', id: done, amount: '306', action: 'clear' }])]);
  const cleared = await report(c, 'unallocated');
  expect(cleared.totals).toMatchObject([{ bucket: 'unallocated', count: 2, centimes: '306' }]);
  expect(cleared.rows.map(r => r.bank)).toEqual(['Compte essai', 'Compte essai']);
}, 120_000);

it('retains the bank assigned by direct clearance without a deposit slip', async () => {
  const c = await fixture();
  const cheque = await one(c, "SELECT app.record_customer_payment($1,'cheque',103,'2026-12-01',$2) AS id",
    [c.p.customer, JSON.stringify({ number: 'DIRECT', bank_name: 'Banque essai' })]);
  const bank = await instrumentAccount(db, c);
  const statement = await grid(c, bank, today, [['DIRECT', '103', '103']], '103');
  const line = await one(c, 'SELECT id FROM app.bank_lines($1)', [statement]);
  await one(c, 'SELECT app.bank_confirm_once($1,$2,$3) AS id', [randomUUID(), line,
    JSON.stringify([{ kind: 'payment', id: cheque, amount: '103', action: 'clear' }])]);
  expect((await report(c, 'unallocated')).rows).toMatchObject([{ id: cheque, bank: 'Compte essai', centimes: '103' }]);
}, 120_000);

it('keeps a transfer unmatched until the linked statement is in scope', async () => {
  const c = await fixture();
  const bank = await instrumentAccount(db, c);
  const payment = await transfer(c, 331);
  const statement = await grid(c, bank, '2026-12-17', [['FUTURE', '331', '331']], '331');
  const line = await one(c, 'SELECT id FROM app.bank_lines($1)', [statement]);
  await one(c, 'SELECT app.bank_confirm_once($1,$2,$3) AS id', [randomUUID(), line,
    JSON.stringify([{ kind: 'payment', id: payment, amount: '331', action: 'link' }])]);

  const before = await report(c, 'incoming');
  expect(before.accounts[0]?.statement).toBeNull();
  expect(before.rows).toMatchObject([{ id: payment, centimes: '331' }]);
  expect(before.totals).toMatchObject([
    { bucket: 'unallocated', count: 1, centimes: '331' },
    { bucket: 'incoming', count: 1, centimes: '331' },
  ]);
  try {
    await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-12-17' $$");
    const after = await report(c, 'incoming');
    expect(after.accounts[0]?.statement?.id).toBe(statement);
    expect(after.rows).toEqual([]);
    expect(after.totals).toMatchObject([{ bucket: 'unallocated', count: 1, centimes: '331' }]);
    expect(await read(c.as('owner'), 'incoming', 1, false, before.totals[1]!.revision)).toEqual({ state: 'changed' });
  } finally {
    await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-12-16' $$");
  }
}, 120_000);

it('only includes the unapplied portion of an incoming transfer', async () => {
  const c = await fixture();
  const invoice = await one(c, "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1,'PRIOR',9999,'2026-11-01','2026-11-05') AS id", [c.p.customer]);
  const transferId = await one(c, "SELECT app.record_customer_payment_once($1,$2,'transfer',15000,'2026-12-04',NULL,NULL,$3::jsonb) AS id",
    [randomUUID(), c.p.customer, JSON.stringify([{ document_id: invoice, amount_centimes: 9999 }])]);
  const r = await report(c, 'unallocated');
  expect(r.rows).toMatchObject([{ id: transferId, original: '15000', centimes: '5001' }]);
  expect(r.totals).toMatchObject([{ bucket: 'unallocated', count: 1, centimes: '5001' },
    { bucket: 'incoming', count: 1, centimes: '15000' }]);
}, 120_000);

it('sums paginated proof to the centime, ignoring future and personal lines', async () => {
  const c = await fixture();
  const bank = await instrumentAccount(db, c);
  await grid(c, bank, '2026-12-15', Array.from({ length: 26 }, (_, i) => ['VIR ' + i, '101', String(101 * (i + 1))]), '2626');
  const first = await report(c, 'credit');
  const revision = first.totals[0]!.revision;
  const second = await report(c, 'credit', 2, revision);
  expect(first.accounts[0]?.statement?.to).toBe('2026-12-15');
  expect(await read(c.as('finance'), 'credit', 2, false, revision)).toEqual({ state: 'changed' });
  expect(first.rows).toHaveLength(25);
  expect(second.rows).toHaveLength(1);
  const all = [...first.rows, ...second.rows];
  expect(new Set(all.map(x => x.id)).size).toBe(26);
  expect(first.totals).toMatchObject([{ bucket: 'credit', count: 26, centimes: all.reduce((n, x) => n + BigInt(x.centimes), 0n).toString() }]);
  await one(c, 'SELECT app.bank_mark_personal_once($1,$2) AS id', [randomUUID(), first.rows[0]!.id]);
  const filtered = await report(c, 'credit');
  expect(filtered.totals).toMatchObject([{ bucket: 'credit', count: 25, centimes: '2525' }]);
  expect(filtered.rows.map(r => r.id)).not.toContain(first.rows[0]!.id);
  // A different line with the same amount restores both count and total.
  await grid(c, bank, today, [['REPLACEMENT', '101', '2727']], '2727', '2626');
  await grid(c, bank, '2026-12-17', [['FUTURE', '871', '3598']], '3598', '2727');
  const replaced = await report(c, 'credit');
  expect(replaced.accounts[0]?.statement?.to).toBe(today);
  expect(replaced.totals).toMatchObject([{ count: 26, centimes: '2626' }]);
  expect(replaced.totals[0]!.revision).not.toBe(revision);
  expect(await read(c.as('owner'), 'credit', 2, false, revision)).toEqual({ state: 'changed' });
}, 120_000);
