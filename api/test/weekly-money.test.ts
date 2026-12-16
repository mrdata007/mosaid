import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { moneyWeekly, moneyWeeklyRows, moneySetWeeklyEmail, moneyWeeklyEmail, type WeeklyMoneyFact } from '@erp/contract';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { instrumentAccount } from '../../db/test/fixtures/issued-instruments.js';
import { lifecycleConfigFromEnv, runLifecycleSend } from '../src/mail/lifecycle-send.js';
import { REGISTRY } from '../src/registry/index.js';

let db: TestDb;
const monday = '2026-12-14';
const sunday = '2026-12-20';
beforeAll(async () => {
  db = await createTestDb();
  // Freeze only this disposable test database's business clock.
  await db.asAdmin(q => q("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-12-14' $$"));
}, 300_000);
afterAll(async () => { await db?.db.close(); });

const admin = (sql: string, args: unknown[]) => db.asAdmin(q => q(sql, args));
const value = (c: InvoicingCo, sql: string, args: unknown[]) =>
  db.asUser(c.as('owner'), async q => (await q<{ v: string }>(sql, args))[0]!.v);

async function read(who: UserCtx, name: string, body: unknown, ai = false) {
  const entry = REGISTRY.get(name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const params = entry.params(entry.op.input.parse(body) as never);
    return entry.map!(await q<Record<string, unknown>>(entry.sql, params));
  });
}
const summary = async (c: InvoicingCo) => moneyWeekly.output.parse(await read(c.as('owner'), moneyWeekly.name, {}));
const proof = async (c: InvoicingCo, fact: WeeklyMoneyFact, cursor: string | null = null) =>
  moneyWeeklyRows.output.parse(await read(c.as('owner'), moneyWeeklyRows.name, { key: fact.key, revision: fact.revision, cursor }));
const enable = (c: InvoicingCo) => admin('UPDATE companies SET weekly_money_brief=true WHERE id=$1', [c.co.companyId]);

async function invoice(c: InvoicingCo, due: string, amounts: number[]) {
  const id = await value(c, "SELECT app.create_invoice_once($1,$2,$3::jsonb,'2026-10-01',$4,NULL) AS v",
    [randomUUID(), c.p.customer, JSON.stringify(amounts.map(n => serviceLine(n))), due]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  return id;
}

async function bill(c: InvoicingCo, due: string, total: number, vat: number) {
  const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: '2026-12-01', due_date: due, total_centimes: total, vat_centimes: vat };
  const lines = [{ description: 'Fourniture', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }];
  const id = await value(c, "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS v",
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)]);
  await value(c, "SELECT app.set_cgi_operation('out',$1,'GOODS') AS v", [id]);
  await value(c, 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
}

function payment(c: InvoicingCo, method: 'cheque' | 'lcn' | 'transfer', amount: number, due: string | null, out = false, doc?: string) {
  const fn = out ? 'record_supplier_payment_once' : 'record_customer_payment_once';
  const info = method === 'transfer' ? {} : { number: randomUUID().slice(0, 10), bank_name: 'Test', ...(due && { due_date: due }) };
  return value(c, `SELECT app.${fn}($1,$2,$3,$4,'2026-12-10',$5::jsonb,NULL,$6::jsonb) AS v`, [
    randomUUID(), out ? c.p.supplier : c.p.customer, method, amount, JSON.stringify(info),
    JSON.stringify(doc ? [{ document_id: doc, amount_centimes: amount }] : []),
  ]);
}

it('keeps the switch and both history thresholds scoped to the current owner', async () => {
  const c = await seedInvoicing(db, 'Weekly gate');
  await admin('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]);
  expect(await summary(c)).toMatchObject({ state: 'off', facts: [] });
  await enable(c);
  for (let i = 0; i < 4; i++) await invoice(c, '2026-10-30', [20000]);
  await payment(c, 'cheque', 20001, null);
  const cancelled = await payment(c, 'cheque', 12345, monday);
  await value(c, "SELECT app.set_payment_status_once($1,$2,'in','cancelled',$3) AS v", [randomUUID(), cancelled, monday]);
  expect(await summary(c)).toMatchObject({ state: 'learning', facts: [] });
  await invoice(c, '2026-10-30', [30000]); // Exactly 45 days, not more.
  expect(await summary(c)).toMatchObject({ state: 'quiet', facts: [] });
  expect(await read(c.as('office'), moneyWeekly.name, {})).toMatchObject({ state: 'off', facts: [] });
  await expect(read(c.as('office'), moneyWeeklyRows.name, { key: 'late', revision: 'x', cursor: null })).rejects.toThrow(/forbidden_role/);
  await expect(read(c.as('owner'), moneyWeekly.name, {}, true)).rejects.toThrow(/forbidden_role/);
}, 90_000);

it('reconciles every visible centime, ignores linked leaves and refreshes after a bounce', async () => {
  const c = await seedInvoicing(db, 'Weekly proofs');
  await enable(c);
  await admin('UPDATE companies SET prices_include_vat=true WHERE id=$1', [c.co.companyId]);
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  const a = await invoice(c, '2026-10-29', [10002, 89999]);
  const b = await invoice(c, '2026-10-28', [19999]);
  const line = (await db.asAdmin(q => q<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [a])))[0]!;
  const credit = await value(c, "SELECT app.create_credit_note_once($1,$2,$3::jsonb,'2026-11-01') AS v",
    [randomUUID(), a, JSON.stringify([{ invoice_line_id: line.id, qty: 1 }])]);
  await value(c, 'SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), credit]);
  const first = await bill(c, monday, 50005, 8334);
  const last = await bill(c, sunday, 60006, 10001);
  await payment(c, 'transfer', 10001, null, true, first);
  const f = await payment(c, 'cheque', 30003, monday, false, a);
  expect((await summary(c)).state).toBe('learning');
  const g = await payment(c, 'lcn', 70008, sunday);
  await value(c, "SELECT app.set_payment_status_once($1,$2,'in','deposited',$3) AS v", [randomUUID(), g, monday]);
  const h = await payment(c, 'lcn', 88009, monday, true);
  await payment(c, 'cheque', 55, '2026-12-13');
  await payment(c, 'lcn', 66, '2026-12-21');
  const bank = await instrumentAccount(db, c);
  const book = await value(c, 'SELECT app.instrument_book_create($1::jsonb) AS v', [JSON.stringify({
    client_event_id: randomUUID(), bank_account_id: bank, kind: 'lcn', series: 'T', first_number: '0000001', last_number: '0000010',
  })]);
  const standalone = randomUUID();
  await admin(`INSERT INTO issued_instruments
    (company_id,id,kind,book_id,bank_account_id,payee_name,amount_centimes,words_lang,place,issue_date,due_date,state,prepared_by,supplier_id,payment_id)
    VALUES ($1,gen_random_uuid(),'lcn',$2,$3,'Linked',88009,'fr','Casa','2026-12-10',$4,'given',$5,$6,$7),
           ($1,$8,'lcn',$2,$3,'Standalone',11992,'fr','Casa','2026-12-10',$9,'given',$5,NULL,NULL)`,
    [c.co.companyId, book, bank, monday, c.co.userIds.owner, c.p.supplier, h, standalone, sunday]);
  const brief = await summary(c);
  expect(brief).toMatchObject({ today: monday, monday, state: 'ready' });
  expect(brief.facts.map(x => [x.key, x.count, x.centimes])).toEqual([
    ['late', 1, '79995'], ['bills', 2, '100010'], ['incoming', 2, '100011'], ['outgoing', 2, '100001'],
  ]);
  const ids = [[b, a], [first, last], [f, g], [h, standalone]];
  for (const [i, fact] of brief.facts.entries()) {
    const page = await proof(c, fact);
    expect(page.rows.map(r => r.id)).toEqual(ids[i]);
    expect(page.rows.reduce((n, r) => n + BigInt(r.centimes), 0n)).toBe(BigInt(fact.centimes));
  }
  await value(c, "SELECT app.set_payment_status_once($1,$2,'in','bounced',$3,'absence_ou_insuffisance_provision',NULL) AS v", [randomUUID(), f, monday]);
  expect(await proof(c, brief.facts[0]!)).toEqual({ stale: true, rows: [], nextCursor: null });
  expect((await summary(c)).facts.map(x => x.centimes)).toEqual(['109998', '100010', '70008', '100001']);
}, 90_000);

it('scopes page tokens to one company, rejects stale pages and rechecks the portfolio plan', async () => {
  const c = await seedInvoicing(db, 'Weekly paging');
  const other = await seedInvoicing(db, 'Weekly isolation');
  await enable(c);
  await enable(other);
  const ids: string[] = [];
  for (let i = 101; i <= 151; i++) ids.push(await payment(c, 'cheque', i, monday));
  const fact = (await summary(c)).facts[0]!;
  expect(fact).toMatchObject({ key: 'incoming', count: 51, centimes: '6426' });
  const first = await proof(c, fact);
  expect(first.rows).toHaveLength(50);
  expect(first.nextCursor).toBeTruthy();
  const last = await proof(c, fact, first.nextCursor);
  expect(last.nextCursor).toBeNull();
  expect([...first.rows, ...last.rows].map(row => row.id)).toEqual(ids.sort());
  const stale = { stale: true, nextCursor: null, rows: [] };
  expect(await proof(c, fact, 'invalid')).toEqual(stale);
  expect((await summary(other)).state).toBe('learning');
  await payment(other, 'lcn', 1, monday);
  await payment(other, 'lcn', 2, monday);
  expect((await summary(other)).facts[0]).toMatchObject({ count: 2, centimes: '3' });
  expect(await proof(other, fact, first.nextCursor)).toEqual(stale);
  await payment(c, 'cheque', 101, monday);
  expect(await proof(c, fact, first.nextCursor)).toEqual(stale);
  await admin("UPDATE companies SET plan_tier='atelier' WHERE id=$1", [c.co.companyId]);
  expect((await summary(c)).state).toBe('learning');
  await expect(proof(c, fact)).rejects.toThrow(/forbidden_role/);
}, 90_000);

it('takes owner consent through the registry and sends a single empty French envelope through lifecycle', async () => {
  const c = await seedInvoicing(db, 'Weekly lifecycle');
  const owner = c.as('owner');
  const email = 'weekly-owner@mosaid.test';
  await enable(c);
  await admin('INSERT INTO auth.credentials(user_id,email,email_verified_at) VALUES ($1,$2,now())', [owner.userId, email]);
  await admin("CREATE OR REPLACE FUNCTION app._weekly_money_now() RETURNS timestamp LANGUAGE sql STABLE AS $$ SELECT timestamp '2026-12-14 08:00' $$", []);
  await payment(c, 'cheque', 12345, monday);
  await payment(c, 'lcn', 67890, sunday);
  const sent: unknown[] = [];
  const run = (dryRun: boolean) => runLifecycleSend({
    db: db.db, config: lifecycleConfigFromEnv({
      WEEKLY_MONEY_EMAIL: process.env.WEEKLY_MONEY_EMAIL,
      N8N_LIFECYCLE_URL: 'https://lifecycle.invalid/', N8N_LIFECYCLE_KEY: 'fixture',
    }),
    fetcher: async (_url, options) => {
      sent.push(JSON.parse(options.body));
      return { ok: true, status: 200 };
    },
  }, { dryRun });
  try {
    vi.stubEnv('WEEKLY_MONEY_EMAIL', 'off');
    expect(await read(owner, moneyWeeklyEmail.name, {})).toEqual({ state: 'unavailable' });
    await expect(read(owner, moneySetWeeklyEmail.name, { enabled: true })).rejects.toThrow('invalid_event');
    vi.stubEnv('WEEKLY_MONEY_EMAIL', 'on');
    expect(await read(owner, moneyWeeklyEmail.name, {})).toEqual({ state: 'off' });
    expect(await run(false)).toMatchObject({ claimed: 0, done: 0 });
    expect(await read(owner, moneySetWeeklyEmail.name, { enabled: true })).toEqual({ state: 'on' });
    expect(await run(true)).toMatchObject({ weeklyConfigured: true, live: false });
    expect(sent).toEqual([]);
    expect(await run(false)).toMatchObject({ claimed: 1, done: 1 });
    expect(await run(false)).toMatchObject({ claimed: 0, done: 0 });
    expect(sent).toEqual([{ event: 'weekly_money_brief', email, name: '', lang: 'fr', params: {} }]);
    expect(await read(owner, moneySetWeeklyEmail.name, { enabled: false })).toEqual({ state: 'off' });
  } finally {
    vi.unstubAllEnvs();
  }
}, 90_000);
