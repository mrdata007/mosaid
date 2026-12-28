import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { moneyMargins as op, type MarginScope } from '@erp/contract';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import { approveInvoiceText, chairLine, createInvoice, postInvoice, serviceLine } from '../../db/test/fixtures/invoicing.js';
import { REGISTRY } from '../src/registry/index.js';
import { financeTools } from '../src/agent/tools/finance/index.js';

let db: TestDb;
let c: ContractsCo;
let owner: UserCtx;
const admin = (sql: string, params: unknown[]) => db.asAdmin(q => q(sql, params));
const value = (sql: string, params: unknown[]) => c.val<string>(owner, sql, params);

beforeAll(async () => {
  db = await createTestDb();
  // Fixture décomptes are billed on 15 March. Keep earlier invoices in this
  // disposable company on the same date for the chronological posting rule.
  await admin("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-03-15' $$", []);
  c = await seedContractsCo(db, 'Margins');
  owner = c.as('owner');
  await admin("UPDATE companies SET plan_tier='marches', weekly_money_brief=true, cost_basis='ht', prices_include_vat=true WHERE id=$1", [c.co.companyId]);
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
}, 300_000);
afterAll(async () => { await db?.db.close(); });

function read(scope: MarginScope, id: string | null = null, who = owner, ai = false) {
  const entry = REGISTRY.get(op.name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    const params = entry.params(op.input.parse({ scope, id, search: '' }) as never);
    return op.output.parse(entry.map!(await q<Record<string, unknown>>(entry.sql, params)));
  });
}
const site = () => value("SELECT app.create_chantier_once($1,NULL,'BTP',NULL,'{}'::jsonb,'suivi',ARRAY['Work']) AS v", [randomUUID()]);
async function invoice() {
  const id = await value('SELECT app.create_invoice_once($1,$2,$3::jsonb,app.today(),app.today(),NULL) AS v',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(12000), serviceLine(36000)])]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, owner, id);
  return id;
}

it('rejects foreign keys, shop or AI contexts and respects company, plan and document rights', async () => {
  const other = await seedContractsCo(db, 'Other');
  await admin('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [other.co.companyId]);
  expect(await read('site', null, other.as('owner'))).toEqual({ state: 'off' });
  expect(await read('product')).toMatchObject({ state: 'list', items: [{ id: c.prod.product }] });
  await admin("UPDATE enrolled_devices SET kind='shop' WHERE id=$1", [other.co.deviceId]);
  await expect(read('site',null,{ ...other.as('owner'), deviceId: other.co.deviceId })).rejects.toThrow('forbidden_role');
  await expect(read('site', null, c.as('office'))).rejects.toThrow('forbidden_role');
  await expect(read('site', null, owner, true)).rejects.toThrow('forbidden_role');
  await expect(read('product', other.prod.product)).rejects.toThrow('not_found');
  const id = await site();
  await admin("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='sites.view_all'", [c.co.roleIds.finance]);
  await expect(read('site', id, c.as('finance'))).rejects.toThrow(/not_found|forbidden_role/);
  await admin("UPDATE companies SET plan_tier='pro' WHERE id=$1", [c.co.companyId]);
  await expect(read('contract')).rejects.toThrow('forbidden_role');
  await admin("UPDATE companies SET plan_tier='marches' WHERE id=$1", [c.co.companyId]);
  const tools = financeTools({ read: async () => { throw new Error('no session'); } });
  const result = await tools.margins.run!({ token: 'test', aiChannel: true, threadId: randomUUID(), lang: 'fr',
    signal: new AbortController().signal, now: () => new Date() }, { scope: 'site', id, search: '' });
  expect(result.rows[0]).toMatchObject({ state: 'manual_only' });
}, 90_000);

it('nets a posted credit and reconciles validated labour without exposing employee identifiers', async () => {
  const project = await site();
  const id = await invoice();
  const line = await db.asAdmin(async q => (await q<{ id: string }>(
    'SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [id]))[0]!.id);
  const credit = await value('SELECT app.create_credit_note_once($1,$2,$3::jsonb,app.today()) AS v',
    [randomUUID(), id, JSON.stringify([{ invoice_line_id: line, qty: 1 }])]);
  await value('SELECT app.post_credit_note_once($1,$2) AS v', [randomUUID(), credit]);
  await db.asAdmin(async q => {
    await q('ALTER TABLE invoices DISABLE TRIGGER USER');
    await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [project, id]);
    await q('ALTER TABLE invoices ENABLE TRIGGER USER');
    await q("INSERT INTO timesheet_lines(company_id,project_id,employee_id,work_date,minutes,hourly_cost_centimes,status,validated_by,validated_at,created_by) VALUES($1,$2,$3,app.today(),75,6000,'validated',$4,now(),$4)",
      [c.co.companyId,project,c.prod.e1,owner.userId]);
  });
  const result = await read('site',project);
  expect(result).toMatchObject({ state: 'detail', sales: '30000', costs: '7500', margin: '22500' });
  expect(JSON.stringify(result)).not.toContain(c.prod.e1);
  const local = financeTools({ read: (_ctx, work) => work({ run: async () => result }) });
  const guarded = await local.margins.run!({ token: 'test', aiChannel: false, threadId: randomUUID(), lang: 'fr',
    signal: new AbortController().signal, now: () => new Date() }, { scope: 'site', id: project, search: '' });
  expect(guarded.rows).toEqual([{ state: 'manual_only', route: '/a/finance/marges', refsTruncated: false }]);
  expect(guarded.resultRefs).toEqual([]);
  expect(result).toMatchObject({ rows: expect.arrayContaining([
    expect.objectContaining({ kind: 'credit', centimes: '-10000', id: credit }),
    expect.objectContaining({ kind: 'labour', centimes: '7500', minutes: '75' }),
  ]) });
}, 90_000);

it('separates an empty product and a shared contract project from real margins', async () => {
  expect(await read('product', c.prod.product)).toMatchObject({ state: 'detail', costs: null, margin: null });
  expect(await read('price', c.cat.screw)).toMatchObject({ state: 'detail', rows: [], unit: 'piece' });
  const id = await createContract(db,c);
  const project = await db.asAdmin(async q => (await q<{ project_id: string }>('SELECT project_id FROM contracts WHERE id=$1',[id]))[0]!.project_id);
  await createContract(db,c,{ project_id: project });
  expect(await read('contract',id)).toMatchObject({ state: 'detail', margin: null, issues: expect.arrayContaining(['shared']) });
}, 90_000);

async function bill(line: object, total: number) {
  const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: '2026-03-01', total_centimes: total, vat_centimes: total/6 };
  const lines = [{ ...line, line_total_centimes: total, vat_centimes: total/6, vat_rate_bp: 2000 }];
  const id = await value("SELECT app.propose_supplier_invoice($1,'test/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS v",
    [randomUUID(),JSON.stringify(header),JSON.stringify(lines)]);
  await value("SELECT app.set_cgi_operation('out',$1,'GOODS') AS v",[id]);
  await value('SELECT app.confirm_supplier_invoice($1) AS v',[id]);
  return id;
}

it('uses the billed décompte rather than the agreed contract price and deducts subcontracting', async () => {
  const id = await createContract(db,c);
  const project = await db.asAdmin(async q => (await q<{ project_id: string }>('SELECT project_id FROM contracts WHERE id=$1',[id]))[0]!.project_id);
  const lines = await priceLines(db,id);
  await approveTerms(db,c,id);
  const entry = await runDecompte(db,c,id,{ [lines.l1]: 400, [lines.l2]: 50 });
  await approveInvoiceText(db,c,entry.invoice!);
  await postInvoice(db,owner,entry.invoice!);
  await value("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',100,100000,'test',NULL) AS v", [c.cat.wood,c.cat.warehouse]);
  await value("SELECT app.create_chantier_once($1,$2,NULL,NULL,'{}'::jsonb,'suivi',NULL) AS v", [randomUUID(),project]);
  const request = await value("SELECT app.draft_site_request_once($1,$2,NULL,'urgent',$3::jsonb) AS v",
    [randomUUID(), project, JSON.stringify([{ item_id: c.cat.wood, qty: 10, unit_id: c.cat.piece }])]);
  await value('SELECT app.site_request_to_transfer_once($1,$2,$3,$4::jsonb) AS v',
    [randomUUID(), request, c.cat.warehouse, JSON.stringify([{ item_id: c.cat.wood, qty_base: 10 }])]);
  const use = await value('SELECT app.site_stock_use_once($1,$2,$3,NULL,3) AS v', [randomUUID(),project,c.cat.wood]);
  const sub = await bill({ description: 'Sous-traitance', project_id: project }, 600000);
  const cost = await db.asAdmin(async q => (await q<{ id: string }>('SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1',[sub]))[0]!.id);
  await value("SELECT app.set_project_cost_kind('supplier_invoice_line',$1,'subcontracting') AS v", [cost]);
  expect(await read('contract',id)).toMatchObject({
    sales: '8000000', costs: '503000', margin: '7497000',
    rows: expect.arrayContaining([
      expect.objectContaining({ id: sub, kind: 'subcontract', centimes: '500000' }),
      expect.objectContaining({ id: use, kind: 'material', centimes: '3000' }),
    ]),
  });
}, 90_000);

it('compares a box of 100 against 200 pieces at the posted base quantity', async () => {
  const a = await bill({ item_id: c.cat.screw, unit_id: c.cat.box, qty: 1 },12000);
  const b = await bill({ item_id: c.cat.screw, unit_id: c.cat.piece, qty: 200 },21600);
  expect(await read('price',c.cat.screw)).toMatchObject({ basis:'ht', unit:'piece', rows: expect.arrayContaining([
    expect.objectContaining({ id: a, quantity:'100', amount:'10000', centimes:'10000' }),
    expect.objectContaining({ id: b, quantity:'200', amount:'18000', centimes:'9000' }),
  ]) });
}, 90_000);

it('deducts only the actual delivery valuation for a billed stock product', async () => {
  await value("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'opening',10,380000,'test',NULL) AS v", [c.chair,c.cat.warehouse]);
  const doc = await createInvoice(db,owner,c.p.customer,[chairLine(c,2,60000)]);
  await postInvoice(db,owner,doc,c.cat.warehouse);
  expect(await read('product',c.prod.product)).toMatchObject({ sales:'100000', costs:'76000', margin:'24000' });
  await db.asAdmin(async q => {
    await q('ALTER TABLE invoice_lines DISABLE TRIGGER USER');
    await q('UPDATE invoice_lines SET delivery_note_line_id=NULL WHERE invoice_id=$1',[doc]);
    await q('ALTER TABLE invoice_lines ENABLE TRIGGER USER');
  });
  expect(await read('product',c.prod.product)).toMatchObject({
    sales:'100000', costs:null, margin:null, issues:expect.arrayContaining(['unmatched']),
  });
}, 90_000);

// 1633: the list reads the caller's project rights once. It must answer exactly what the two row rules answered in 1548.
it('lists the sites and contracts the row rules allow: owner, sites.view_all, member, neither', async () => {
  const mine = await site(), other = await site();
  await createContract(db,c); // on its own regular project
  const onSite = await createContract(db,c,{ project_id: other });
  await admin("INSERT INTO chantier_members(company_id,project_id,user_id,role,added_by) VALUES($1,$2,$3,'chef',$4)",
    [c.co.companyId, mine, c.co.userIds.finance, owner.userId]);
  const finance = c.as('finance');
  const role = c.co.roleIds.finance;
  await admin("INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES($1,$2,'contracts.view') ON CONFLICT DO NOTHING", [c.co.companyId, role]);
  const sites = await db.asAdmin(q => q<{ id: string }>('SELECT project_id AS id FROM chantiers'));
  const contracts = await db.asAdmin(q => q<{ id: string; project_id: string }>('SELECT id, project_id FROM contracts'));
  const same = async (who: UserCtx) => {
    const allowed = async (id: string, rule: string) => (await db.asUser(who, q => q<{ v: boolean }>(`SELECT ${rule} AS v`, [id])))[0]!.v;
    const expected = { site: [] as string[], contract: [] as string[] };
    for (const s of sites) if (await allowed(s.id, 'app.can_see_project($1) AND app.can_see_site($1)')) expected.site.push(s.id);
    for (const k of contracts) if (await allowed(k.project_id, 'app.can_see_project($1)')) expected.contract.push(k.id);
    for (const scope of ['site','contract'] as const) {
      const got = await read(scope, null, who);
      if (got.state !== 'list') throw new Error(got.state);
      expect(got.more).toBe(false);
      expect(got.items.map(i => i.id).sort()).toEqual(expected[scope].sort());
    }
    return expected;
  };
  expect((await same(owner)).site.length).toBe(sites.length);
  const scoped = await same(finance);
  expect(scoped.site).toEqual([mine]);
  expect(scoped.contract.length).toBeGreaterThan(0);
  expect(scoped.contract).not.toContain(onSite);
  await expect(read('site', other, finance)).rejects.toThrow('not_found');
  await expect(read('contract', onSite, finance)).rejects.toThrow('not_found');
  await admin("INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES($1,$2,'sites.view'),($1,$2,'sites.view_all')", [c.co.companyId, role]);
  expect((await same(finance)).site.length).toBe(sites.length);
  await admin("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code IN ('sites.view','sites.view_all')", [role]);
  await admin('DELETE FROM chantier_members WHERE user_id=$1', [c.co.userIds.finance]);
  expect((await same(finance)).site).toEqual([]);
}, 90_000);

it('lists 300 sites quickly: the rights are read once, not per site (1633)', async () => {
  await db.asAdmin(async q => {
    // Old statistics, as after a big import: tables measured while nearly empty, then filled.
    for (const table of ['projects','chantiers']) {
      await q(`ALTER TABLE ${table} SET (autovacuum_enabled = off)`);
      await q(`ANALYZE ${table}`);
    }
    await q(`INSERT INTO projects(company_id,number,year,name,photo_path,created_by)
      SELECT $1,900000+g,2026,'Vitesse '||g,'placeholder:web',$2 FROM generate_series(1,600) g`, [c.co.companyId, owner.userId]);
    await q(`INSERT INTO chantiers(project_id,company_id,created_by)
      SELECT id,company_id,$2 FROM projects WHERE company_id=$1 AND number BETWEEN 900001 AND 900300`, [c.co.companyId, owner.userId]);
  });
  for (const who of [owner, c.as('finance')]) {
    await read('site', null, who); // warm
    const t0 = performance.now();
    const got = await read('site', null, who);
    const ms = performance.now() - t0;
    expect(got).toMatchObject({ state: 'list', more: who === owner });
    // measured 20-45 ms with up to 2,000 sites; 1548 took 2.3 s here on its good plan and over 60 s on its bad one
    expect(ms).toBeLessThan(500);
  }
}, 90_000);
