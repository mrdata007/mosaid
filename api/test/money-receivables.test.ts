import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { accountingDashboard, moneyFinanceWeekly, moneyFinanceWeeklyRows, moneyReceivableCheck, moneyReceivables,
  moneyRecordContact, type ReceivableRow } from '@erp/contract';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { REGISTRY } from '../src/registry/index.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';

let db: TestDb;
const today = '2026-12-15';
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-12-15' $$");
}, 300_000);
afterAll(async () => { await db?.db.close(); });

async function call(who: UserCtx, name: string, body: unknown, ai = false) {
  const entry = REGISTRY.get(name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const params = entry.params(entry.op.input.parse(body) as never);
    return entry.op.output.parse(entry.map!(await q<Record<string, unknown>>(entry.sql, params)));
  });
}
const list = async (who: UserCtx, after: string | null = null) =>
  moneyReceivables.output.parse(await call(who, moneyReceivables.name, { after }));
const selected = ({ invoiceId, revision }: ReceivableRow) => ({ invoiceId, revision });
const check = (who: UserCtx, row: ReceivableRow) => call(who, moneyReceivableCheck.name, selected(row));
const log = (who: UserCtx, row: ReceivableRow, promiseOn: string | null, eventId = randomUUID()) =>
  call(who, moneyRecordContact.name, { ...selected(row), channel: 'call', promiseOn, eventId });
const ownerValue = (c: InvoicingCo, sql: string, params: unknown[]) =>
  db.asUser(c.as('owner'), async q => (await q<{ v: string }>(sql, params))[0]!.v);
async function company() {
  const c = await seedInvoicing(db, 'Disposable receivables ' + randomUUID());
  await db.db.query('UPDATE public.companies SET weekly_money_brief=true, prices_include_vat=true WHERE id=$1', [c.co.companyId]);
  await db.db.query("UPDATE public.customers SET phone='0612345678' WHERE id=$1", [c.p.customer]);
  return c;
}
const opening = (c: InvoicingCo, due: string | null, amount = 10001) =>
  ownerValue(c, "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1,$2,$3,'2026-09-01',$4::date) AS v",
    [c.p.customer, randomUUID().slice(0, 12), amount, due]);

it('distinguishes seven unpaid items in accounting from four posted invoices in Finance', async () => {
  const c = await company();
  const owner = c.as('owner');
  const progress = (who: UserCtx) => call(who, moneyFinanceWeekly.name, { includeProgress: true });
  for (let i = 0; i < 3; i++) await opening(c, '2026-11-01');
  const post = async () => {
    const id = await ownerValue(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today(),app.today(),NULL) AS v',
      [randomUUID(), c.p.customer, JSON.stringify([serviceLine(12000)])]);
    await approveInvoiceText(db, c, id);
    await postInvoice(db, owner, id);
  };
  for (let i = 0; i < 4; i++) await post();
  for (const who of [owner, c.as('finance')]) {
    expect(await call(who, accountingDashboard.name, {})).toMatchObject({ sales: { unpaid: { count: 7 } } });
    expect(await progress(who)).toMatchObject({ state: 'learning', progress: { invoices: 4, instruments: 0 } });
    expect(await call(who, moneyFinanceWeekly.name, {})).not.toHaveProperty('progress');
  }
  await post();
  expect(await progress(owner)).toMatchObject({ state: 'quiet', facts: [] });
  expect(await progress(c.as('finance'))).not.toHaveProperty('progress');
}, 90_000);

it('keeps the weekly balance but removes the reminder during a pause or a payment promise', async () => {
  const c = await company();
  const owner = c.as('owner');
  for (let i = 0; i < 5; i++) {
    const id = await ownerValue(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,$4::date,$4::date,NULL) AS v',
      [randomUUID(), c.p.customer, JSON.stringify([serviceLine(i ? 12000 : 59996)]), i ? today : '2026-10-29']);
    await approveInvoiceText(db, c, id);
    await postInvoice(db, owner, id);
  }
  const row = (await list(owner)).rows[0]!;
  const brief = async (who: UserCtx) => moneyFinanceWeekly.output.parse(await call(who, moneyFinanceWeekly.name, {}));
  const before = await brief(owner);
  const page = async (who: UserCtx, revision: string, include = true) => moneyFinanceWeeklyRows.output.parse(
    await call(who, moneyFinanceWeeklyRows.name, { key: 'late', revision, cursor: null, ...(include && { includeReminders: true }) }));
  const rev = before.facts[0]!.revision;
  const legacy = await page(owner, rev, false);
  expect(legacy.rows).toMatchObject([{ id: row.invoiceId, centimes: '59996' }]);
  expect(legacy.rows[0]).not.toHaveProperty('reminderRevision');
  expect((await page(owner, rev)).rows[0]?.reminderRevision).toBe(row.revision);
  const finance = c.as('finance');
  const financeRev = (await brief(finance)).facts[0]!.revision;
  await db.db.query("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='collection.send'", [c.co.roleIds.finance]);
  expect(await page(finance, financeRev)).toEqual(legacy);
  const pause = await ownerValue(c, "SELECT app.collection_pause('customer',$1,'Litige',NULL) AS v", [c.p.customer]);
  expect(await page(owner, rev)).toEqual(legacy);
  await ownerValue(c, 'SELECT app.collection_resume($1) AS v', [pause]);
  const fresh = (await list(owner)).rows[0]!;
  expect((await page(owner, rev)).rows[0]?.reminderRevision).toBe(fresh.revision);
  expect(await log(owner, fresh, '2026-12-20')).toEqual({ recorded: true });
  expect(await check(owner, fresh)).toEqual({ valid: false });
  expect(await brief(owner)).toEqual(before);
  expect(await page(owner, rev)).toEqual(legacy);
}, 90_000);

it('shows exact outstanding balances after credits, partial payment, bounce and cancellation', async () => {
  const c = await company();
  const who = c.as('owner');
  expect(await list(who)).toMatchObject({ state: 'empty', totalCentimes: null, rows: [] });
  const invoice = await ownerValue(c, "SELECT app.create_invoice_once($1,$2,$3::jsonb,'2026-10-01','2026-10-30',NULL) AS v",
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(10002), serviceLine(89999)])]);
  expect((await list(who)).state).toBe('empty');
  await approveInvoiceText(db, c, invoice);
  await postInvoice(db, who, invoice);
  const [line] = await db.db.query<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [invoice]);
  const credit = await ownerValue(c, "SELECT app.create_credit_note_once($1,$2,$3::jsonb,'2026-11-01') AS v",
    [randomUUID(), invoice, JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }])]);
  await ownerValue(c, 'SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), credit]);
  const pay = (method: string, n: number) => ownerValue(c,
    "SELECT app.record_customer_payment_once($1,$2,$3,$4,'2026-12-10',$5::jsonb,NULL,$6::jsonb) AS v",
    [randomUUID(), c.p.customer, method, n, JSON.stringify(method === 'transfer' ? {} : { number: randomUUID().slice(0, 10), bank_name: 'Test' }),
      JSON.stringify([{ document_id: invoice, amount_centimes: n }])]);
  await pay('transfer', 10001);
  const cheque = await pay('cheque', 30003);
  const pending = await list(who);
  expect(pending).toMatchObject({ totalCentimes: '49995', count: 1, rows: [
    { invoiceId: invoice, openCentimes: '49995', daysLate: 46, action: 'allowed', phone: '0612345678' },
  ] });
  await ownerValue(c, "SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'absence_ou_insuffisance_provision',NULL) AS v",
    [randomUUID(), cheque, today]);
  expect(await check(who, pending.rows[0]!)).toEqual({ valid: false });
  expect((await list(who)).totalCentimes).toBe('79998');
  const other = await pay('cheque', 79998);
  expect((await list(who)).state).toBe('empty');
  await ownerValue(c, "SELECT app.set_payment_status_once($1,$2,'in','cancelled',$3) AS v", [randomUUID(), other, today]);
  expect((await list(who)).totalCentimes).toBe('79998');
  const site = await ownerValue(c, "SELECT app.create_chantier_once($1,NULL,'Site',NULL,'{}'::jsonb,'direct',NULL) AS v", [randomUUID()]);
  await db.db.query("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='sites.view_all'", [c.co.roleIds.finance]);
  // The net figure would reveal a credit on a site the finance member cannot open.
  await db.asAdmin(async q => {
    await q("SET LOCAL session_replication_role = 'replica'");
    await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [site, credit]);
  });
  expect((await list(c.as('finance'))).state).toBe('empty');
  expect((await list(who)).totalCentimes).toBe('79998');
}, 90_000);

it('rechecks both pause scopes and the company setting before any follow-up', async () => {
  const c = await company();
  const owner = c.as('owner');
  const id = await opening(c, '2026-10-30');
  const other = await opening(c, '2026-11-01');
  await ownerValue(c, "SELECT app.collection_log($1,'copy',ARRAY[$2]::uuid[],NULL) AS v", [c.p.customer,id]);
  const first = (await list(owner)).rows[0]!;
  expect(first.lastContact?.channel).toBe('copy');
  expect((await list(owner)).rows[1]?.lastContact).toBeNull();
  expect(await check(owner, first)).toEqual({ valid: true });
  const pause = (scope: string, ref: string, until: string | null) =>
    ownerValue(c, "SELECT app.collection_pause($1,$2,'Litige',$3) AS v", [scope, ref, until]);
  const invPause = await pause('invoice', id, today);
  expect(await check(owner, first)).toEqual({ valid: false });
  expect(await log(owner, first, null)).toEqual({ recorded: false });
  expect((await list(owner)).rows).toMatchObject([
    { invoiceId: id, phone: null, action: 'paused', pause: { scope: 'invoice', reason: 'Litige', until: today } },
    { invoiceId: other, action: 'allowed' },
  ]);
  await ownerValue(c, 'SELECT app.collection_resume($1) AS v', [invPause]);
  const customerPause = await pause('customer', c.p.customer, null);
  const rows = (await list(owner)).rows;
  expect(rows.every(r => r.action === 'paused' && r.pause?.scope === 'customer' && !r.phone)).toBe(true);
  await ownerValue(c, 'SELECT app.collection_resume($1) AS v', [customerPause]);
  await db.db.query('UPDATE customers SET active=false WHERE id=$1', [c.p.customer]);
  expect((await list(owner)).rows[0]).toMatchObject({ action: 'disabled', phone: null });
  expect(await check(owner, first)).toEqual({ valid: false });
  await db.db.query('UPDATE customers SET active=true WHERE id=$1', [c.p.customer]);
  await db.db.query('INSERT INTO collection_settings(company_id, enabled) VALUES ($1,false) ON CONFLICT (company_id) DO UPDATE SET enabled=false', [c.co.companyId]);
  expect((await list(owner)).rows[0]).toMatchObject({ action: 'disabled', phone: null });
  expect(await check(owner, first)).toEqual({ valid: false });
});

it('records an explicit conversation once, keeps a promise through its date and survives raw SQL replay', async () => {
  const c = await company();
  const who = c.as('finance');
  await opening(c, '2026-11-01');
  const owner = c.as('owner');
  const peer = (await list(owner)).rows[0]!;
  const row = (await list(who)).rows[0]!;
  expect(row.lastContact).toBeNull();
  await expect(log(who, row, '2026-12-14')).rejects.toThrow('invalid_date');
  const event = randomUUID();
  expect(await log(who, row, today, event)).toEqual({ recorded: true });
  expect(await log(owner, peer, null)).toEqual({ recorded: false });
  expect(await log(who, row, today, event)).toEqual({ recorded: true });
  expect(await log(who, row, null, event)).toEqual({ recorded: false });
  expect(await log(who, row, null)).toEqual({ recorded: false });
  await db.db.exec(await readFile(join(MIGRATIONS_DIR, '1537_money_receivables.sql'), 'utf8'));
  const [saved] = (await list(who)).rows;
  expect(saved).toMatchObject({ promiseOn: today, lastContact: { channel: 'call' }, action: 'promised', phone: null });
  expect(await check(who, saved!)).toEqual({ valid: false });
  expect(await db.db.query(`SELECT
    (SELECT count(*)::int FROM app.money_contacts WHERE company_id=$1) AS contacts,
    (SELECT count(*)::int FROM public.collection_reminders WHERE company_id=$1) AS reminders,
    (SELECT count(*)::int FROM public.mail_outbox WHERE company_id=$1) AS emails`, [c.co.companyId]))
    .toEqual([{ contacts: 1, reminders: 0, emails: 0 }]);
  await expect(db.asUser(who, q => q('SELECT * FROM app.money_contacts'))).rejects.toThrow(/permission denied/);
});

it('keeps conversations out of company copies and refuses every log on a read-only plan', async () => {
  expect((await catalog(db.db)).has('app.money_contacts')).toBe(true);
  expect(Object.values(skippedTables).flat()).toContain('app.money_contacts');
  expect(copyTables).not.toContain('app.money_contacts');
  const c = await company();
  const owner = c.as('owner');
  await opening(c, '2026-11-01');
  const row = (await list(owner)).rows[0]!;
  await db.asAdmin(q => q(`UPDATE companies SET plan_state='trial', trial_ends_on=app._casablanca_day(now()) - 5
    WHERE id=$1`, [c.co.companyId]));
  expect((await list(owner)).rows[0]).toMatchObject({ action: 'view', phone: null });
  expect(await check(owner, row)).toEqual({ valid: false });
  await expect(log(owner, row, null)).rejects.toThrow('account_read_only');
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]));
  await expect(log(owner, row, null)).rejects.toThrow('account_read_only');
  expect(await db.db.query('SELECT 1 FROM app.money_contacts WHERE company_id=$1', [c.co.companyId])).toEqual([]);
});

it('protects company, roles, channel, write rights and rollout at the source', async () => {
  const a = await company();
  const b = await company();
  const owner = a.as('owner');
  await opening(a, '2026-11-01');
  const row = (await list(owner)).rows[0]!;
  expect(await check(b.as('owner'), row)).toEqual({ valid: false });
  expect(await log(b.as('owner'), row, null)).toEqual({ recorded: false });
  expect((await list(b.as('owner'))).state).toBe('empty');
  await expect(list(a.as('office'))).rejects.toThrow('forbidden_role');
  await expect(call(owner, moneyReceivables.name, { after: null }, true)).rejects.toThrow('forbidden_role');
  await db.db.query("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='collection.send'", [a.co.roleIds.finance]);
  expect((await list(a.as('finance'))).rows[0]).toMatchObject({ action: 'view', phone: null });
  await expect(log(a.as('finance'), row, null)).rejects.toThrow('forbidden_role');
  await db.db.query('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [a.co.companyId]);
  expect(await list(owner)).toMatchObject({ state: 'off', rows: [], totalCentimes: null });
  expect(await log(owner, row, null)).toEqual({ recorded: false });
});

it('keeps imported balances, distinguishes missing and future dates and rejects stale pages', async () => {
  const c = await company();
  const who = c.as('owner');
  const ids = [await opening(c, null), await opening(c, '2026-12-17')];
  for (let i = 0; i < 24; i++) ids.push(await opening(c, '2026-12-01'));
  const page = await list(who);
  expect(page).toMatchObject({ count: 26, totalCentimes: '260026', next: expect.any(String) });
  expect(page.rows[24]).toMatchObject({ invoiceId: ids[1], daysLate: 0, action: 'not_due' });
  const last = await list(who, page.next);
  expect(last.rows).toMatchObject([{ invoiceId: ids[0], kind: 'opening', action: 'undated', dueDate: null, daysLate: null }]);
  const all = [...page.rows, ...last.rows];
  expect(all.map(r => r.invoiceId).sort()).toEqual(ids.sort());
  expect(all.reduce((sum, r) => sum + BigInt(r.openCentimes), 0n)).toBe(260026n);
  await opening(c, '2026-12-12');
  expect(await list(who, page.next)).toMatchObject({ state: 'stale', rows: [], totalCentimes: null });
}, 90_000);
