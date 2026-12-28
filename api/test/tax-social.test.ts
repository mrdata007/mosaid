import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mePermissions, moneyDirectorAccess, moneyTaxSocial } from '@erp/contract';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, approveInvoiceText, postInvoice, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { REGISTRY } from '../src/registry/index.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec(readFileSync(new URL('../../db/migrations/1547_tax_social.sql', import.meta.url), 'utf8'));
  await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-02-05' $$");
}, 300_000);
afterAll(async () => { await db?.db.close(); });

async function read(who: UserCtx, ai = false) {
  const op = REGISTRY.get(moneyTaxSocial.name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    return moneyTaxSocial.output.parse(op.map!(await q<Record<string, unknown>>(op.sql, op.params({} as never))));
  });
}
async function report(c: InvoicingCo) {
  const data = await read(c.as('owner'));
  if (data.state !== 'ready') throw new Error(data.state);
  return data;
}
async function fixture() {
  const c = await seedInvoicing(db, 'Fiscal ' + randomUUID());
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=true WHERE id=$1', [c.co.companyId]));
  return c;
}

it('keeps the switch and role boundary, refuses AI and does not invent a default calendar', async () => {
  const c = await seedInvoicing(db, 'Off');
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]));
  expect(await read(c.as('owner'))).toEqual({ state: 'off' });
  await expect(read(c.as('worker'))).rejects.toThrow('forbidden_role');
  await expect(read(c.as('owner'), true)).rejects.toThrow('forbidden_role');
  expect(moneyTaxSocial.input.safeParse({ companyId: c.co.companyId }).success).toBe(false);
  expect((await report(await fixture())).vat).toBeNull();
});

it('opens for the same people with the construction pack on or off, and says so to the web', async () => {
  const c = await fixture();
  const role = c.co.roleIds.finance;
  const setPack = (on: boolean) => db.asAdmin(q => q('UPDATE companies SET construction_pack=$2 WHERE id=$1', [c.co.companyId, on]));
  const ask = async (name: string, who: UserCtx, input: object = {}) => {
    const op = REGISTRY.get(name)!;
    return db.asUser(who, async q => op.op.output.parse(op.map!(await q<Record<string, unknown>>(op.sql, op.params(input as never)))));
  };
  const access = async (who: UserCtx) => (await ask(moneyDirectorAccess.name, who, { includeTaxSocial: true }) as { taxSocial?: boolean }).taxSocial;
  const both = async (who: UserCtx) => [await access(who), (await read(who)).state];
  for (const pack of [true, false]) {
    await setPack(pack);
    expect(await both(c.as('owner'))).toEqual([true, 'ready']);
    // The finance template does not see every chantier: refused the company-wide figures, pack or not.
    expect(await both(c.as('finance'))).toEqual([false, 'restricted']);
    expect(await access(c.as('worker'))).toBe(false);
    await expect(read(c.as('worker'))).rejects.toThrow('forbidden_role');
  }
  // Why the web cannot decide alone: with the pack off the owner's own list leaves the code out.
  expect(await ask(mePermissions.name, c.as('owner'))).not.toContain('sites.view_all');

  await db.asAdmin(q => q(`INSERT INTO role_permissions(company_id,role_id,permission_code)
    SELECT $1,$2,x FROM unnest(ARRAY['sites.view','sites.view_all']) x`, [c.co.companyId, role]));
  for (const pack of [true, false]) {
    await setPack(pack);
    expect(await both(c.as('finance'))).toEqual([true, 'ready']);
  }
  await db.asAdmin(q => q("DELETE FROM role_permissions WHERE role_id=$1 AND permission_code='vat.view'", [role]));
  expect(await access(c.as('finance'))).toBe(false);
  await expect(read(c.as('finance'))).rejects.toThrow('forbidden_role');
  // The company's Finance switch, and a tab opened before the field existed (strict answer, unchanged).
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]));
  expect(await both(c.as('owner'))).toEqual([false, 'off']);
  expect(await ask(moneyDirectorAccess.name, c.as('owner'))).not.toHaveProperty('taxSocial');
});

it('uses the confirmed quarter and ignores the reminder day and empty zero summaries', async () => {
  const c = await fixture();
  await db.asAdmin(q => q(`INSERT INTO finance_agent_settings(company_id,vat_regime,vat_period,vat_deadline_day,
    vat_confirmed_at,vat_confirmed_by) VALUES ($1,'debit','quarterly',15,now(),$2)`,[c.co.companyId,c.as('owner').userId]));
  expect((await report(c)).vat).toEqual({ start: '2026-01-01', end: '2026-03-31', baseDate: '2026-04-30',
    period: 'quarterly', regime: 'debit', estimate: null, rows: [], declaration: null });
});

it('matches the live ledger and proofs exactly, preserving the unadjusted Saturday base date', async () => {
  const c = await fixture();
  await ledgerOn(db, c.co.companyId, '2026-01-01');
  const id = await db.asUser(c.as('owner'), async q => (await q<{ id: string }>(
    'SELECT app.create_invoice_once($1,$2,$3::jsonb,$4,$5,NULL) AS id',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(120000)]), '2026-01-15', '2026-02-05']))[0]!.id);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  await db.asUser(c.as('owner'), q => q("SELECT app.record_customer_payment($1,'transfer',120000,'2026-01-20',NULL,NULL,$2::jsonb)",
    [c.p.customer, JSON.stringify([{ document_id: id, amount_centimes: 120000 }])]));
  const vat = (await report(c)).vat!;
  expect(vat).toMatchObject({ baseDate: '2026-02-28', period: 'monthly', estimate: '20000', declaration: null });
  expect(vat.rows.map(x => [x.side,x.centimes])).toEqual([['collected','20000']]);
  // A frozen return may have used carry-forward credit. It is not a payment.
  await db.asAdmin(q => q(`INSERT INTO vat_returns(company_id,year,period_no,period_kind,period_start,period_end,
      regime,lines,collected_centimes,deductible_centimes,withheld_centimes,credit_used_centimes,due_centimes,
      credit_centimes,declared_by)
      VALUES ($1,2026,1,'monthly','2026-01-01','2026-01-31',$2,'[]',20000,0,0,101,19899,0,$3)`,
    [c.co.companyId,vat.regime,c.as('owner').userId]));
  const filed = (await report(c)).vat!;
  expect(filed.declaration).toMatchObject({ due: '19899', credit: '0' });
  expect(filed).not.toHaveProperty('remaining');
});

it('subtracts linked transfers once, isolates tenants and hides uncertain cheque balances and payroll details', async () => {
  const c = await fixture();
  const ctx = c.as('owner');
  await db.asUser(ctx, q => q('SELECT app.set_payroll_enabled(true)'));
  const run = randomUUID();
  const args = [ctx.companyId,run,ctx.userId];
  await db.asAdmin(async q => {
    await q(`INSERT INTO pay_runs(company_id,id,year,month,status,number,prepared_by,computed_by,computed_at,
      checked_by,checked_at,posted_by,posted_at,params_snapshot,client_event_id)
      VALUES ($1,$2,2026,1,'valide','PAIE-2026-0001',$3,$3,now(),$3,now(),$3,now(),'{}',gen_random_uuid())`,args);
    await q(`INSERT INTO ledger_pay_run_events(company_id,run_id,event,event_date,label,lines,total_centimes)
      VALUES ($1,$2,'post','2026-01-31','private', '[{"key":"payroll_cnss","credit":10002},
        {"key":"payroll_cnss","debit":1},{"key":"payroll_net","credit":88888}]',98890)`,args.slice(0,2));
    await q(`INSERT INTO pay_run_payments(company_id,run_id,created_by,kind,method,paid_on,amount_centimes,note) VALUES
      ($1,$2,$3,'cnss','virement','2026-02-01',2001,'private'),
      ($1,$2,$3,'cnss','virement','2026-02-02',500,'private'),
      ($1,$2,$3,'cnss','virement','2026-02-06',400,'private'),
      ($1,$2,$3,'ir','virement','2026-02-02',100,'private')`,args);
  });
  const first = (await report(c)).cnss;
  expect(first).toMatchObject([{ id: run, contribution: '10001', remaining: '7500', checkCheques: false,
    transfers: [{ centimes: '2001' },{ centimes: '500' }] }]);
  expect(JSON.stringify(first)).not.toMatch(/private|88888/);
  expect(JSON.stringify(await report(await fixture()))).not.toContain(run);
  await db.asAdmin(q => q(`INSERT INTO pay_run_payments(company_id,run_id,created_by,kind,method,paid_on,amount_centimes)
      VALUES ($1,$2,$3,'cnss','cheque','2026-02-03',300)`,args));
  expect((await report(c)).cnss).toMatchObject([{ remaining: null, checkCheques: true }]);
  await db.asUser(ctx, q => q('SELECT app.set_payroll_enabled(false)'));
  expect((await report(c)).cnss).toBeNull();
});
