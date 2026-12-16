import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { moneyInstrumentExposure as op, type OpInput } from '@erp/contract';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { REGISTRY } from '../src/registry/index.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec(await readFile(join(MIGRATIONS_DIR, '1538_instrument_exposure.sql'), 'utf8'));
}, 300_000);
afterAll(async () => { await db?.db.close(); });

async function read(who: UserCtx, input: OpInput<typeof op> = {}, ai = false) {
  const entry = REGISTRY.get(op.name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const rows = await q<Record<string, unknown>>(entry.sql, entry.params(op.input.parse(input) as never));
    return op.output.parse(entry.map!(rows));
  });
}
async function ready(c: InvoicingCo, input: OpInput<typeof op> = {}) {
  const result = await read(c.as('owner'), input);
  if (result.state !== 'ready') throw new Error(result.state);
  return result;
}
const admin = (sql: string, args: unknown[]) => db.asAdmin(q => q(sql, args));
const value = (c: InvoicingCo, sql: string, args: unknown[]) =>
  db.asUser(c.as('owner'), async q => (await q<{ v: string }>(sql, args))[0]!.v);
const enable = (c: InvoicingCo) => admin('UPDATE companies SET weekly_money_brief=true, prices_include_vat=true WHERE id=$1', [c.co.companyId]);

async function invoice(c: InvoicingCo, ...amounts: number[]) {
  const id = await value(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today(),app.today(),NULL) AS v',
    [randomUUID(), c.p.customer, JSON.stringify(amounts.map(n => serviceLine(n)))]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  return id;
}
async function pay(c: InvoicingCo, method: 'cheque' | 'lcn' | 'transfer', amount: number, links: [string, number][] = []) {
  const info = method === 'transfer' ? {} : {
    number: randomUUID().slice(0, 10), bank_name: 'Test',
    ...(method === 'lcn' && { due_date: await value(c, 'SELECT (app.today()+5)::text AS v', []) }),
  };
  return value(c, 'SELECT app.record_customer_payment_once($1,$2,$3,$4,app.today(),$5::jsonb,NULL,$6::jsonb) AS v',
    [randomUUID(), c.p.customer, method, amount, JSON.stringify(info),
      JSON.stringify(links.map(([document_id, amount_centimes]) => ({ document_id, amount_centimes })))]);
}
function status(c: InvoicingCo, id: string, state: 'deposited' | 'bounced' | 'cancelled' | 'cleared') {
  return value(c, "SELECT app.set_payment_status_once($1,$2,'in',$3,app.today(),$4,NULL) AS v",
    [randomUUID(), id, state, state === 'bounced' ? 'absence_ou_insuffisance_provision' : null]);
}

it('checks the switch, plan, finance rights and company on every page', async () => {
  const c = await seedInvoicing(db, 'Portfolio gates');
  await admin('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]);
  const other = await seedInvoicing(db, 'Another company');
  await enable(other);
  await pay(other, 'cheque', 99999);
  expect(await read(c.as('owner'))).toEqual({ state: 'off' });
  await enable(c);
  await status(c, await pay(c, 'cheque', 444), 'cancelled');
  await status(c, await pay(c, 'cheque', 111), 'cleared');
  expect(await read(c.as('owner'))).toMatchObject({ state: 'empty' });
  await expect(read(c.as('office'))).rejects.toThrow('forbidden_role');
  await expect(read(c.as('owner'), {}, true)).rejects.toThrow('forbidden_role');
  const id = await pay(c, 'cheque', 10001);
  expect(await read(c.as('finance'))).toMatchObject({
    state: 'ready', pendingCount: 1, pendingCentimes: '10001', bouncedCentimes: null,
    items: [{ id, dueDate: null, invoices: [], unallocatedCentimes: '10001', ifUnpaidCentimes: null }],
  });
  await admin("UPDATE companies SET plan_tier='atelier' WHERE id=$1", [c.co.companyId]);
  expect(await read(c.as('owner'), { bucket: 'pending', page: 2 })).toEqual({ state: 'off' });
}, 90_000);

it('counts each instrument once and reopens only the selected gross allocations after credits and partial payments', async () => {
  const c = await seedInvoicing(db, 'Customer instruments');
  await enable(c);
  const a = await invoice(c, 10002, 89999);
  const b = await invoice(c, 60006);
  const [line] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [a]));
  const credit = await value(c, 'SELECT app.create_credit_note_once($1,$2,$3::jsonb,app.today()) AS v',
    [randomUUID(), a, JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }])]);
  await value(c, 'SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), credit]);
  await pay(c, 'transfer', 10001, [[a, 10001]]);
  const links: [string, number][] = [[a, 30003], [b, 20002]];
  const paper = await pay(c, 'cheque', 70008, links);
  const lcn = await pay(c, 'lcn', 12345, [[a, 12345]]);
  await status(c, lcn, 'deposited');
  const first = await ready(c);
  expect(first).toMatchObject({ pendingCentimes: '82353', pendingCount: 2, bouncedCount: 0 });
  expect(first.items.find(p => p.id === paper)).toMatchObject({
    unallocatedCentimes: '20003', ifUnpaidCentimes: '127659',
    invoices: [
      { id: a, appliedCentimes: '30003', openCentimes: '37650', ifUnpaidCentimes: '67653' },
      { id: b, appliedCentimes: '20002', openCentimes: '40004', ifUnpaidCentimes: '60006' },
    ],
  });
  expect(first.items.find(p => p.id === lcn)).toMatchObject({ status: 'deposited', ifUnpaidCentimes: '49995' });
  await status(c, paper, 'bounced');
  const bounced = () => ready(c, { bucket: 'bounced' });
  const reopened = await bounced();
  expect(reopened).toMatchObject({
    pendingCentimes: '12345', bouncedCentimes: '70008', bouncedCount: 1,
    items: [{ id: paper, hasReplacement: false, ifUnpaidCentimes: null,
      invoices: [{ id: a, openCentimes: '67653' }, { id: b, openCentimes: '60006' }] }],
  });
  const replacement = await pay(c, 'transfer', 70008, links);
  await value(c, 'SELECT app.bounce_settle_once($1,$2,$3) AS v', [randomUUID(), paper, replacement]);
  expect((await bounced()).items[0]).toMatchObject({
    hasReplacement: true, invoices: [{ id: a, openCentimes: '37650' }, { id: b, openCentimes: '40004' }],
  });
  await status(c, replacement, 'cancelled');
  expect((await bounced()).items).toEqual(reopened.items);
}, 90_000);

it('excludes earlier manual releases from a later bounce on the same business day', async () => {
  const c = await seedInvoicing(db, 'Reallocated cheque');
  await enable(c);
  const a = await invoice(c, 50000);
  const b = await invoice(c, 60000);
  const paper = await pay(c, 'cheque', 40000, [[a, 40000]]);
  const [allocation] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [paper]));
  await value(c, "SELECT app.release_allocation_once($1,'in',$2) AS v", [randomUUID(), allocation!.id]);
  await value(c, "SELECT app.allocate_payment_once($1,'in',$2,$3,40000,'{}'::jsonb) AS v", [randomUUID(), paper, b]);
  expect((await ready(c)).items[0]).toMatchObject({ ifUnpaidCentimes: '60000', invoices: [{ id: b, openCentimes: '20000' }] });
  await status(c, paper, 'bounced');
  expect((await ready(c)).items[0]).toMatchObject({ invoices: [{ id: b, openCentimes: '60000' }] });
}, 90_000);

async function restrictDocument(c: InvoicingCo, id: string) {
  const site = await value(c, "SELECT app.create_chantier_once($1,NULL,'Site',NULL,'{}'::jsonb,'direct',NULL) AS v", [randomUUID()]);
  await admin("DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code='sites.view_all'",
    [c.co.companyId, c.co.roleIds.finance]);
  // Only in this disposable fixture, move one posted document to the restricted site.
  await db.asAdmin(async q => {
    await q('ALTER TABLE invoices DISABLE TRIGGER USER');
    await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [site, id]);
    await q('ALTER TABLE invoices ENABLE TRIGGER USER');
  });
}

it('hides the entire cheque if one of its invoices is on a restricted site, including after a bounce', async () => {
  const c = await seedInvoicing(db, 'Restricted portfolio');
  await enable(c);
  const a = await invoice(c, 60000);
  const b = await invoice(c, 50000);
  const paper = await pay(c, 'cheque', 45789, [[a, 30000], [b, 15789]]);
  expect(await read(c.as('finance'))).toMatchObject({ pendingCount: 1 });
  await restrictDocument(c, b);
  expect(await read(c.as('finance'))).toMatchObject({ state: 'empty' });
  await status(c, paper, 'bounced');
  expect(await read(c.as('finance'))).toMatchObject({ state: 'empty' });
  expect((await ready(c)).items[0]?.invoices).toHaveLength(2);
}, 90_000);

it.each(['invoice', 'credit note'])('keeps a replacement linked to a hidden %s private even after release', async hidden => {
  const c = await seedInvoicing(db, 'Restricted replacement');
  await enable(c);
  const a = await invoice(c, 60000);
  const b = await invoice(c, 10000, 50000);
  const paper = await pay(c, 'cheque', 40000, [[a, 40000]]);
  await status(c, paper, 'bounced');
  let restricted = b;
  if (hidden === 'credit note') {
    const [line] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [b]));
    restricted = await value(c, 'SELECT app.create_credit_note_once($1,$2,$3::jsonb,app.today()) AS v',
      [randomUUID(), b, JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }])]);
    await value(c, 'SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), restricted]);
  }
  await restrictDocument(c, restricted);
  const history = () => read(c.as('finance'), { bucket: 'bounced' });
  const before = await history();
  expect(before).toMatchObject({ pendingCount: 0, bouncedCount: 1, items: [{ id: paper, hasReplacement: false }] });
  const replacement = await pay(c, 'cheque', 40000, [[b, 40000]]);
  await value(c, 'SELECT app.bounce_settle_once($1,$2,$3) AS v', [randomUUID(), paper, replacement]);
  expect(await history()).toEqual(before);
  const [link] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [replacement]));
  await value(c, "SELECT app.release_allocation_once($1,'in',$2) AS v", [randomUUID(), link!.id]);
  expect(await history()).toEqual(before);
  expect(await ready(c, { bucket: 'bounced' })).toMatchObject({
    pendingCount: 1, pendingCentimes: '40000', items: [{ id: paper, hasReplacement: true }],
  });
}, 90_000);

it('returns complete proof across pages even when 51 cheques have the same face value and no due date', async () => {
  const c = await seedInvoicing(db, 'Paged portfolio');
  await enable(c);
  const ids: string[] = [];
  for (let i = 0; i < 51; i++) ids.push(await pay(c, 'cheque', 101));
  const first = await ready(c);
  const last = await ready(c, { bucket: 'pending', page: 2 });
  expect(first).toMatchObject({ page: 1, pendingCount: 51, pendingCentimes: '5151' });
  expect(last).toMatchObject({ page: 2, pendingCount: 51, pendingCentimes: '5151' });
  expect(first.items).toHaveLength(50);
  expect([...first.items, ...last.items].map(p => p.id)).toEqual(ids.sort());
}, 90_000);

it('restores the gross invoice effect of a cheque with withholding, while its face and allocated amount stay net', async () => {
  const c = await seedInvoicing(db, 'Withholding');
  await enable(c);
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]);
  await value(c, "SELECT app.set_company_cost_basis('ht') AS v", []);
  const doc = await value(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today(),app.today(),NULL) AS v',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(100000, 'Travaux', { vat_rate_bp: 2000 })])]);
  await value(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS') AS v", [doc]);
  await approveInvoiceText(db, c, doc);
  await postInvoice(db, c.as('owner'), doc);
  const paper = await pay(c, 'cheque', 100000);
  await value(c, "SELECT app.allocate_payment_once($1,'in',$2,$3,100000,$4::jsonb) AS v",
    [randomUUID(), paper, doc, JSON.stringify({ gross_centimes: 120000, certificate_ref: 'RAS-1538' })]);
  expect(await ready(c)).toMatchObject({
    pendingCentimes: '100000', items: [{ id: paper, unallocatedCentimes: '0', ifUnpaidCentimes: '120000',
      invoices: [{ id: doc, appliedCentimes: '100000', openCentimes: '0', ifUnpaidCentimes: '120000' }] }],
  });
}, 90_000);
