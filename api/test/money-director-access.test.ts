import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { isPlanReadOp, moneyDirectorAccess as op, moneyFinanceWeekly, moneyFinanceWeeklyRows,
  moneyWeekly, moneyWeeklyRows, requiredPlanForOp } from '@erp/contract';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, serviceLine } from '../../db/test/fixtures/invoicing.js';
import { REGISTRY } from '../src/registry/index.js';
import { isRead } from './read-ops.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  // The runner has applied 1528 once. Also exercise raw replay.
  await db.db.exec(await readFile(join(MIGRATIONS_DIR, '1528_money_director_access.sql'), 'utf8'));
}, 300_000);
afterAll(async () => { await db?.db.close(); });

const denied = { enabled: false, owner: false, weekly: false, receivables: false, exposure: false, cash: false };
const full = { enabled: true, owner: true, weekly: true, receivables: true, exposure: true, cash: true };
const finance = { ...full, owner: false };
const as = (c: SeededCompany, role: Role): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const enable = (c: SeededCompany, tier: 'atelier' | 'pro' | 'marches') =>
  db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=true, plan_tier=$2 WHERE id=$1', [c.companyId, tier]));

async function run(who: UserCtx, name: string, body: unknown = {}, ai = false) {
  const entry = REGISTRY.get(name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const rows = await q<Record<string, unknown>>(entry.sql, entry.params(entry.op.input.parse(body) as never));
    return entry.map!(rows);
  });
}
const read = async (who: UserCtx, ai = false) => op.output.parse(await run(who, op.name, {}, ai));
const summary = async (who: UserCtx) => moneyFinanceWeekly.output.parse(await run(who, moneyFinanceWeekly.name));
const progress = async (who: UserCtx) => moneyFinanceWeekly.output.parse(
  await run(who, moneyFinanceWeekly.name, { includeProgress: true }));
const proof = async (who: UserCtx, revision: string) => moneyFinanceWeeklyRows.output.parse(
  await run(who, moneyFinanceWeeklyRows.name, { key: 'incoming', revision, cursor: null }));

it('registers a strict non-shop read on every tier and never accepts a requested identity or returns settings', () => {
  expect(REGISTRY.get(op.name)?.guard).toBe('member_no_shop');
  for (const { name } of [moneyFinanceWeekly, moneyFinanceWeeklyRows]) {
    expect(REGISTRY.get(name)?.guard).toEqual({ allOf: ['cash.view', 'payments.view', 'supplier_payments.view'] });
    expect(isRead(name)).toBe(true);
    expect(isPlanReadOp(name)).toBe(true);
    expect(requiredPlanForOp(name, {})).toBeNull();
  }
  expect(isRead(op.name)).toBe(true);
  expect(isPlanReadOp(op.name)).toBe(true);
  expect(requiredPlanForOp(op.name, {})).toBeNull();
  expect(op.input.safeParse({ companyId: 'other' }).success).toBe(false);
  expect(moneyFinanceWeekly.input.safeParse({ includeProgress: true, companyId: 'other' }).success).toBe(false);
  expect(op.output.safeParse({ ...denied, tier: 'pro' }).success).toBe(false);
  expect(op.output.safeParse({ ...denied, enabled: true }).success).toBe(false);
});

it('uses only this company and makes a switched-off rollout indistinguishable from insufficient rights', async () => {
  const a = await seedCompany(db, 'Director A');
  const b = await seedCompany(db, 'Director B');
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id IN ($1,$2)', [a.companyId, b.companyId]));
  expect(await read(as(a, 'owner'))).toEqual(denied);
  await enable(a, 'pro');
  expect(await read(as(a, 'owner'))).toEqual(full);
  expect(await read(as(a, 'finance'))).toEqual(finance);
  expect(await read(as(a, 'office'))).toEqual(denied);
  expect(await read(as(b, 'owner'))).toEqual(denied);
  await expect(read({ ...as(a, 'owner'), companyId: b.companyId })).rejects.toThrow('not_member');
  await enable(a, 'atelier');
  expect((await progress(as(a, 'owner'))).progress).toEqual({ invoices: 0, instruments: null });
  expect(await read(as(a, 'owner'))).toEqual({ ...full, exposure: false });
  expect(await read(as(a, 'finance'))).toEqual({ ...finance, exposure: false });
  await enable(a, 'marches');
  expect(await read(as(a, 'finance'))).toEqual(finance);
});

it('requires the three finance rights, with collection.view for receivables and no send right for reads', async () => {
  const c = await seedCompany(db, 'Director rights');
  await enable(c, 'pro');
  const who = as(c, 'finance');
  const revoke = (permission: string) => db.asAdmin(q => q(
    'DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code=$3',
    [c.companyId, c.roleIds.finance, permission]));
  await revoke('collection.send');
  expect(await read(who)).toEqual(finance);
  await revoke('collection.view');
  expect(await read(who)).toEqual({ ...finance, receivables: false });
  await revoke('sales.view');
  expect((await progress(who)).progress).toEqual({ invoices: null, instruments: 0 });
  expect(await read(who)).toEqual({ ...denied, enabled: true, cash: true, weekly: true });
  await revoke('purchases.view');
  await enable(c, 'atelier');
  expect(await read(who)).toEqual({ ...denied, enabled: true, cash: true });
  expect(await summary(who)).toMatchObject({ state: 'off', facts: [] });
  await revoke('cash.view');
  expect(await read(who)).toEqual(denied);
});

it('blocks AI and shared devices even when the user is the owner', async () => {
  const c = await seedCompany(db, 'Director channels');
  await enable(c, 'pro');
  await expect(read(as(c, 'owner'), true)).rejects.toThrow('forbidden_role');
  await db.asAdmin(q => q("UPDATE enrolled_devices SET kind='shop' WHERE id=$1", [c.deviceId]));
  await expect(read(as(c, 'owner'))).rejects.toThrow('forbidden_role');
  await expect(summary(as(c, 'finance'))).rejects.toThrow('forbidden_role');
  await expect(progress(as(c, 'finance'))).rejects.toThrow('forbidden_role');
  await expect(proof(as(c, 'finance'), 'x')).rejects.toThrow('forbidden_role');
});

it('gives finance its own live proofs without granting the owner reads or email', async () => {
  const c = await seedCompany(db, 'Finance proofs');
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.companyId]));
  const { customer } = await seedPartners(db, c);
  const owner = as(c, 'owner');
  const who = as(c, 'finance');
  const stale = { stale: true, nextCursor: null, rows: [] };
  expect(await summary(who)).toMatchObject({ state: 'off', facts: [] });
  expect(await progress(who)).toEqual(await summary(who));
  expect(await proof(who, 'x')).toEqual(stale);
  await enable(c, 'pro');
  await expect(summary(as(c, 'office'))).rejects.toThrow('forbidden_role');
  await expect(proof(as(c, 'office'), 'x')).rejects.toThrow('forbidden_role');
  await expect(run(who, moneyFinanceWeekly.name, {}, true)).rejects.toThrow('forbidden_role');
  const cheque = (amount: number) => db.asUser(owner, async q => (await q<{ id: string }>(
    "SELECT app.record_customer_payment_once($1,$2,'cheque',$3,app.today(),jsonb_build_object('number',$4::text,'bank_name','Test','due_date',app.today()),NULL,'[]'::jsonb) AS id",
    [randomUUID(), customer, amount, randomUUID().slice(0, 10)]))[0]!.id);
  const a = await cheque(10101);
  expect(await summary(who)).toMatchObject({ state: 'learning', facts: [] });
  expect((await progress(who)).progress).toEqual({ invoices: 0, instruments: 1 });
  expect(await run(owner, moneyWeekly.name)).toEqual(await summary(owner));
  expect((await progress(owner)).progress).toEqual({ invoices: 0, instruments: 1 });
  const b = await cheque(20202);
  const brief = await summary(who);
  expect(await progress(who)).toEqual(brief);
  expect(brief.facts).toMatchObject([{ key: 'incoming', count: 2, centimes: '30303' }]);
  const revision = brief.facts[0]!.revision;
  const page = await proof(who, revision);
  expect(page.stale).toBe(false);
  expect(page.rows.map(r => r.id).sort()).toEqual([a, b].sort());
  expect(page.rows.map(r => r.centimes).sort()).toEqual(['10101', '20202']);
  const original = await summary(owner);
  expect(original).toEqual(await run(owner, moneyWeekly.name));
  expect(await proof(who, original.facts[0]!.revision)).toEqual(stale);
  expect(await run(who, moneyWeekly.name)).toMatchObject({ state: 'off', facts: [] });
  await expect(run(who, moneyWeeklyRows.name, { key: 'incoming', revision, cursor: null })).rejects.toThrow('forbidden_role');
  for (const sql of ['SELECT app.money_weekly_email(true)', 'SELECT app.money_set_weekly_email(true,true)']) {
    await expect(db.asUser(who, q => q(sql))).rejects.toThrow('forbidden_role');
  }
  // A hidden project must remove the entire document, even from the fact count.
  const site = await db.asUser(owner, async q => (await q<{ id: string }>(
    "SELECT app.create_chantier_once($1,NULL,'Hidden',NULL,'{}'::jsonb,'suivi',ARRAY['Works']) AS id",
    [randomUUID()]))[0]!.id);
  const invoice = await db.asUser(owner, async q => (await q<{ id: string }>(
    "SELECT app.add_customer_open_item_once(gen_random_uuid(), $1,'F-001',30177,app.today()-80,app.today()-70) AS id",
    [customer]))[0]!.id);
  await db.asAdmin(async q => {
    await q("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='sites.view_all'", [c.roleIds.finance]);
    await q('ALTER TABLE invoices DISABLE TRIGGER USER');
    await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [site, invoice]);
    await q('ALTER TABLE invoices ENABLE TRIGGER USER');
  });
  expect((await summary(owner)).facts[0]).toMatchObject({ key: 'late', count: 1, centimes: '30177' });
  expect(await summary(who)).toEqual(brief);
  await enable(c, 'atelier');
  await expect(proof(who, revision)).rejects.toThrow('forbidden_role');
  await enable(c, 'pro');
  await db.asAdmin(q => q("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='cash.view'", [c.roleIds.finance]));
  await expect(summary(who)).rejects.toThrow('forbidden_role');
  await expect(proof(who, revision)).rejects.toThrow('forbidden_role');
}, 90_000);

it('excludes hidden credit notes from both balances, old proofs and the five-invoice gate', async () => {
  const c = await seedInvoicing(db, 'Finance credits');
  await enable(c.co, 'pro');
  const owner = c.as('owner');
  const who = c.as('finance');
  const value = (sql: string, args: unknown[]) => db.asUser(owner, async q => (await q<{ v: string }>(sql, args))[0]!.v);
  const site = await value("SELECT app.create_chantier_once($1,NULL,'Private',NULL,'{}'::jsonb,'suivi',ARRAY['Work']) AS v", [randomUUID()]);
  await db.asAdmin(async q => {
    await q("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='sites.view_all'", [c.co.roleIds.finance]);
    await q("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
    await q('UPDATE companies SET prices_include_vat=true WHERE id=$1', [c.co.companyId]);
  });
  const currentInvoice = async () => {
    const id = await value('SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today(),app.today(),NULL) AS v',
      [randomUUID(), c.p.customer, JSON.stringify([serviceLine(12000)])]);
    await approveInvoiceText(db, c, id);
    await postInvoice(db, owner, id);
  };
  const invoice = await value('SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today()-80,app.today()-70,NULL) AS v',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(12000), serviceLine(36000)])]);
  await approveInvoiceText(db, c, invoice);
  await postInvoice(db, owner, invoice);
  const line = await db.asAdmin(async q => (await q<{ id: string }>(
    'SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [invoice]))[0]!.id);
  const credit = await value('SELECT app.create_credit_note_once($1,$2,$3::jsonb,app.today()) AS v',
    [randomUUID(), invoice, JSON.stringify([{ invoice_line_id: line, qty: 1 }])]);
  await value('SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), credit]);

  for (let i = 0; i < 4; i++) await currentInvoice();
  const today = (await summary(who)).today;
  const supplierDoc = async (total: number, corrects?: string) => {
    const vat = total / 6;
    const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: today, total_centimes: total,
      vat_centimes: vat, ...(corrects ? { corrects_id: corrects } : { due_date: today }) };
    const lines = [{ description: 'Service', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }];
    const id = await value("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,$4::app.payable_kind) AS v",
      [randomUUID(), JSON.stringify(header), JSON.stringify(lines), corrects ? 'credit_note' : 'invoice']);
    if (!corrects) await value("SELECT app.set_cgi_operation('out',$1,'GOODS') AS v", [id]);
    await value('SELECT app.confirm_supplier_invoice($1) AS v', [id]);
    return id;
  };
  const bill = await supplierDoc(60000);
  const refund = await supplierDoc(12000, bill);
  const before = await summary(who);
  expect(before.facts).toMatchObject([{ key: 'late', centimes: '36000' }, { key: 'bills', centimes: '48000' }]);
  const refundLine = await db.asAdmin(async q => (await q<{ id: string }>(
    'SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1', [refund]))[0]!.id);
  await value("SELECT app.assign_cost_to_project('supplier_invoice_line',$1,$2) AS v", [refundLine, site]);
  expect((await summary(who)).facts).toEqual([before.facts[0]]);
  // Force the analogous customer credit onto a hidden site in this disposable fixture.
  await db.asAdmin(async q => {
    await q('ALTER TABLE invoices DISABLE TRIGGER USER');
    await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [site, credit]);
    await q('ALTER TABLE invoices ENABLE TRIGGER USER');
  });
  expect(await summary(who)).toMatchObject({ state: 'learning', facts: [] });
  expect((await progress(who)).progress).toEqual({ invoices: 4, instruments: 0 });
  await currentInvoice();
  expect(await summary(who)).toMatchObject({ state: 'quiet', facts: [] });
  expect(await progress(who)).toEqual(await summary(who));
  for (const { key, revision } of before.facts) {
    expect(await run(who, moneyFinanceWeeklyRows.name, { key, revision, cursor: null }))
      .toEqual({ stale: true, rows: [], nextCursor: null });
  }
  expect((await summary(owner)).facts).toMatchObject([{ key: 'late', centimes: '36000' }, { key: 'bills', centimes: '48000' }]);
}, 90_000);
