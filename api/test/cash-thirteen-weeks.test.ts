import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { moneyCashThirteenWeeks, type CashProjection } from '@erp/contract';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, approveInvoiceText, postInvoice, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { shiftDay } from '../../db/test/fixtures/db-day.js';
import { instrumentAccount } from '../../db/test/fixtures/issued-instruments.js';
import { REGISTRY } from '../src/registry/index.js';

let db: TestDb;
const day = (n: number) => shiftDay('2026-02-05', n);
beforeAll(async () => {
  db = await createTestDb();
  await db.db.exec("CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT date '2026-02-05' $$");
}, 300_000);
afterAll(async () => { await db?.db.close(); });

const owner = async (c: InvoicingCo, text: string, args: unknown[] = []) =>
  db.asUser(c.as('owner'), async q => (await q<{ id: string }>(text, args))[0]?.id);
async function read(who: UserCtx, ai = false) {
  const op = REGISTRY.get(moneyCashThirteenWeeks.name)!;
  return db.asUser(who, async q => {
    if (ai) await q("SELECT set_config('app.ai_channel','1',true)");
    return moneyCashThirteenWeeks.output.parse(op.map!(await q<Record<string, unknown>>(op.sql, op.params({} as never))));
  });
}
async function project(c: InvoicingCo): Promise<CashProjection> {
  const data = await read(c.as('owner'));
  if (data.state !== 'ready') throw new Error(data.state);
  return data;
}
const enable = (c: InvoicingCo) =>
  db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=true WHERE id=$1', [c.co.companyId]));
async function fixture() {
  const c = await seedInvoicing(db, 'Cash ' + randomUUID());
  await enable(c);
  await owner(c, 'SELECT app.set_cash_forecast(true)');
  return c;
}
const bank = (c: InvoicingCo, n: number, amount = '10000') =>
  owner(c, 'SELECT app.set_bank_balance($1::date,$2::bigint)', [day(n), amount]);
function paper(c: InvoicingCo, amount: number, due: number | null, out = false, doc?: string) {
  const details = { number: randomUUID().slice(0, 10), bank_name: 'Test', ...(due === null ? {} : { due_date: day(due) }) };
  const fn = out ? 'record_supplier_payment_once' : 'record_customer_payment_once';
  return owner(c, `SELECT app.${fn}($1,$2,$3,$4,$5,$6::jsonb,NULL,$7::jsonb) AS id`, [
    randomUUID(), out ? c.p.supplier : c.p.customer, out ? 'lcn' : 'cheque', amount, day(-5),
    JSON.stringify(details), JSON.stringify(doc ? [{ document_id: doc, amount_centimes: amount }] : []),
  ]);
}
async function invoice(c: InvoicingCo, amount: number, due: number) {
  const id = (await owner(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,$4,$5,NULL) AS id',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(amount)]), '2026-01-15', day(due)]))!;
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  return id;
}

it('requires both switches, all three cash rights and a non-AI principal', async () => {
  await db.db.exec(readFileSync(new URL('../../db/migrations/1539_cash_thirteen_weeks.sql', import.meta.url), 'utf8'));
  const c = await seedInvoicing(db, 'Disabled forecast');
  await db.asAdmin(q => q('UPDATE companies SET weekly_money_brief=false WHERE id=$1', [c.co.companyId]));
  expect(await read(c.as('owner'))).toEqual({ state: 'off' });
  await enable(c);
  expect(await read(c.as('owner'))).toEqual({ state: 'disabled' });
  await owner(c, 'SELECT app.set_cash_forecast(true)');
  await expect(read(c.as('worker'))).rejects.toThrow('forbidden_role');
  await expect(read(c.as('owner'), true)).rejects.toThrow('forbidden_role');
  expect(moneyCashThirteenWeeks.input.safeParse({ companyId: c.co.companyId }).success).toBe(false);
  await bank(c, 0);
  expect(await project(c)).toMatchObject({ basis: 'empty', opening: null, firstWith: null, firstWithout: null });
});

it('finds the first negative daily close even if the week recovers, with centime proofs for 91 days', async () => {
  const c = await fixture();
  await bank(c, -7, '8766');
  const reg = await owner(c, "SELECT app.create_cash_register('Caisse') AS id");
  await owner(c, "SELECT app.post_cash_movement($1,'from_bank',1234,app.today())", [reg]);
  const ids = [
    await paper(c, 30003, 1), await paper(c, 10001, 2, true), await paper(c, 30003, 9, true),
    await paper(c, 11, 11), await paper(c, 1, 90, true),
  ];
  await paper(c, 654, 91, true);
  const late = await paper(c, 987, -1);
  const noDate = await paper(c, 654, null);
  const cancelled = await paper(c, 600, 1);
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'in','cancelled',app.today())", [randomUUID(), cancelled]);
  const other = await fixture();
  await paper(other, 4567, 1);
  const f = await project(c);
  expect(f.basis).toBe('ready');
  expect(f.opening).toEqual({ centimes: '10000', rows: [
    { kind: 'bank', label: null, centimes: '8766', date: day(-7) },
    { kind: 'cash', label: 'Caisse', centimes: '1234', date: day(0) },
  ] });
  expect(f.excluded.map(r => [r.id, r.due, r.centimes])).toEqual([[late, day(-1), '987'], [noDate, null, '654']]);
  expect(f.firstWith).toBe(day(9));
  expect(f.firstWithout).toBe(day(2));
  expect(f.weeks[0]).toMatchObject({ from: day(0), to: day(6), in: '30003', out: '10001', with: '30002', without: '-1' });
  expect(f.weeks[1]).toMatchObject({ from: day(7), to: day(13), with: '10', without: '-30004' });
  expect(f.weeks[12]).toMatchObject({ to: day(90), with: '9', without: '-30005' });
  const days = f.weeks.flatMap(w => w.days);
  expect(days.map(x => x.day)).toEqual(Array.from({ length: 91 }, (_, i) => day(i)));
  expect(days.flatMap(x => x.rows.map(r => r.id))).toEqual(ids);
  expect(days[9]?.with).toBe('-1');
  let expected = 10000n;
  let stressed = expected;
  for (const x of days) {
    for (const r of x.rows) {
      if (r.direction === 'in') expected += BigInt(r.centimes);
      else { expected -= BigInt(r.centimes); stressed -= BigInt(r.centimes); }
    }
    expect([x.with, x.without]).toEqual([String(expected), String(stressed)]);
  }
});

it('keeps known movements but suppresses balances for missing and stale bank entries or restricted portfolios', async () => {
  const c = await fixture();
  await paper(c, 456, 1, true);
  for (const age of [null, -8]) {
    if (age !== null) await bank(c, age);
    const f = await project(c);
    expect(f).toMatchObject({ basis: 'bank', opening: null, firstWith: null, firstWithout: null });
    expect(f.weeks[0]).toMatchObject({ out: '456', in: null, with: null, without: null });
    expect(f.weeks.flatMap(w => w.days).every(x => x.with === null && x.without === null)).toBe(true);
  }
  await bank(c, 0);
  await db.asAdmin(q => q("UPDATE companies SET plan_tier='atelier' WHERE id=$1", [c.co.companyId]));
  const f = await project(c);
  expect(f.basis).toBe('partial');
  expect(f.weeks.flatMap(w => w.days.flatMap(x => x.rows))).toEqual([]);
});

it.each(['in', 'out'] as const)('keeps restricted payments (%s) out of forecast rows and sums after release', async direction => {
  const c = await fixture();
  await bank(c, 0);
  const site = await owner(c, "SELECT app.create_chantier_once($1,NULL,'Private',NULL,'{}'::jsonb,'suivi',ARRAY['Work']) AS id", [randomUUID()]);
  await db.asAdmin(async q => {
    await q("DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code='sites.view_all'",
      [c.co.companyId, c.co.roleIds.finance]);
    await q("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  });
  let doc: string;
  if (direction === 'in') {
    doc = await invoice(c, 120000, 3);
    // Move only the fixture's posted invoice to the hidden site.
    await db.asAdmin(async q => {
      await q('ALTER TABLE invoices DISABLE TRIGGER USER');
      await q('UPDATE invoices SET project_id=$1 WHERE id=$2', [site, doc]);
      await q('ALTER TABLE invoices ENABLE TRIGGER USER');
    });
  } else {
    // The supplier bill is visible by itself, but its credit is on the restricted site.
    const supplierDoc = async (total: number, corrects?: string) => {
      const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: day(-10),
        total_centimes: total, vat_centimes: total / 6, ...(corrects ? { corrects_id: corrects } : { due_date: day(3) }) };
      const lines = [{ description: 'Service', line_total_centimes: total, vat_centimes: total / 6, vat_rate_bp: 2000 }];
      const id = (await owner(c, "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,$4::app.payable_kind) AS id",
        [randomUUID(), JSON.stringify(header), JSON.stringify(lines), corrects ? 'credit_note' : 'invoice']))!;
      if (!corrects) await owner(c, "SELECT app.set_cgi_operation('out',$1,'GOODS')", [id]);
      await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [id]);
      return id;
    };
    doc = await supplierDoc(120000);
    const credit = await supplierDoc(12000, doc);
    const [line] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1', [credit]));
    await owner(c, "SELECT app.assign_cost_to_project('supplier_invoice_line',$1,$2)", [line!.id, site]);
  }
  const out = direction === 'out';
  const visible = await paper(c, 113, 1, out);
  const finance = () => read(c.as('finance'));
  const before = await finance();
  if (before.state !== 'ready') throw new Error(before.state);
  expect(before.basis).toBe('partial');
  expect(before.weeks[0]?.[direction]).toBe('113');
  expect(before.weeks[0]?.days.flatMap(d => d.rows.map(r => r.id))).toEqual([visible]);
  const payment = await paper(c, 30003, 1, out, doc);
  expect(await finance()).toEqual(before);
  const [link] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [payment]));
  await owner(c, 'SELECT app.release_allocation_once($1,$2,$3)', [randomUUID(), direction, link!.id]);
  expect(await finance()).toEqual(before);
  expect((await project(c)).weeks[0]?.days.flatMap(d => d.rows)).toContainEqual(
    expect.objectContaining({ id: payment, centimes: '30003' }),
  );
}, 90_000);

it('does not count pending allocations twice and reopens the invoice after a bounced cheque', async () => {
  const c = await fixture();
  await bank(c, 0);
  const id = await invoice(c, 120000, 3);
  const cheque = await paper(c, 30003, 2, false, id);
  const before = await project(c);
  expect(before.weeks[0]?.days.flatMap(x => x.rows.map(r => [r.id, r.centimes]))).toEqual([[cheque, '30003'], [id, '89997']]);
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'in','bounced',app.today(),'absence_ou_insuffisance_provision',NULL)", [randomUUID(), cheque]);
  const after = await project(c);
  expect(after.weeks[0]?.days.flatMap(x => x.rows.map(r => [r.id, r.centimes]))).toEqual([[id, '120000']]);
});

it('labels the existing VAT estimate, ignores settled documents and counts recurring costs once', async () => {
  const c = await fixture();
  await ledgerOn(db, c.co.companyId, '2026-01-01');
  await bank(c, 0);
  const id = await invoice(c, 120000, 0);
  await owner(c, "SELECT app.record_customer_payment($1,'transfer',120000,'2026-01-20',NULL,NULL,$2::jsonb)",
    [c.p.customer, JSON.stringify([{ document_id: id, amount_centimes: 120000 }])]);
  await owner(c, "SELECT app.cash_recurring_create('Loyer','out',101,'rent','monthly',31,'2026-02-01','2026-02-28')");
  const f = await project(c);
  expect(f.vat).toBe(true);
  const lines = f.weeks.flatMap(w => w.days.flatMap(x => x.rows));
  expect(lines.map(r => [r.kind, r.centimes, r.due, r.estimate])).toEqual([
    ['recurring', '101', '2026-02-28', false], ['vat', '20000', '2026-02-28', true],
  ]);
});

it('rejects a future statement only when 0565 uses the statement balances, preserving a newer manual total', async () => {
  const c = await fixture();
  await paper(c, 100, 0);
  const account = await instrumentAccount(db, c);
  const [key] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM company_file_keys WHERE company_id=$1', [c.co.companyId]));
  const second = randomUUID();
  await owner(c, "SELECT app.bank_account_add_once($1,$2,'Compte deux','Banque deux',$3,$4,'1234',$5)",
    [randomUUID(), second, key!.id, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 71)]), 'e'.repeat(64)]);
  await db.asAdmin(q => q(`INSERT INTO public.bank_statements
    (company_id, account_id, period_start, period_end, opening_centimes, closing_centimes, status, parser, created_by)
    VALUES ($1,$2,$4,$4,10,10,'balanced','fixture',$6),($1,$3,$5,$5,20,20,'balanced','fixture',$6)`,
    [c.co.companyId, account, second, day(-2), day(1), c.co.userIds.owner]));
  expect(await project(c)).toMatchObject({ basis: 'bank', bankDay: day(-2), opening: null });
  await bank(c, -1, '9007199254740993');
  const f = await project(c);
  expect(f.opening).toEqual({ centimes: '9007199254740993',
    rows: [{ kind: 'bank', date: day(-1), label: null, centimes: '9007199254740993' }] });
  expect(f.weeks[0]?.with).toBe('9007199254741093');
});

it('marks issued tax papers as estimates and withholds anonymous payroll groups with an ambiguous due date', async () => {
  const c = await fixture();
  await bank(c, 0);
  const book = await owner(c, 'SELECT app.instrument_book_create($1::jsonb) AS id', [JSON.stringify({
    client_event_id: randomUUID(), bank_account_id: await instrumentAccount(db, c), kind: 'cheque', series: '',
    first_number: '7000001', last_number: '7000010', received_on: day(0),
  })]);
  const issue = (category: string, amount: number, due: number | null) => owner(c, 'SELECT app.issued_save($1::jsonb) AS id',
    [JSON.stringify({ client_event_id: randomUUID(), book_id: book, non_supplier_category: category, payee_name: 'Test ' + category,
      amount_centimes: amount, words_lang: 'fr', place: 'Casablanca', issue_date: day(0), ...(due === null ? {} : { due_date: day(due) }) })]);
  await issue('impots_taxes', 1201, 2);
  await issue('impot_societes', 2500, 3);
  await issue('cimr', 202, 0);
  const dated = await project(c);
  expect(dated.weeks[0]?.days[0]?.rows.map(r => [r.kind, r.centimes, r.estimate]).sort()).toEqual([
    ['cheque_out', '1201', true], ['cheque_out', '2500', true], ['payroll_other', '202', true],
  ]);
  expect(dated.weeks[0]?.out).toBe('3903');
  await issue('avance_personnel', 222, null);
  const mixed = await project(c);
  expect(mixed).toMatchObject({ basis: 'paper', opening: null, firstWith: null, firstWithout: null });
  expect(mixed.weeks[0]?.out).toBe('3701');
  expect(JSON.stringify(mixed)).not.toMatch(/payroll_other|Test cimr|Test avance_personnel/);
  const admin = await read(c.as('admin'));
  expect(admin).toMatchObject({ state: 'ready', basis: 'partial', payroll: false, opening: null });
  expect(JSON.stringify(admin)).not.toMatch(/payroll_other|Test cimr|Test avance_personnel/);
});

it('subtracts a linked credit once and keeps an uncertain late invoice out of both scenarios', async () => {
  const c = await fixture();
  await bank(c, 0);
  const late = await invoice(c, 3601, -1);
  const id = await owner(c, 'SELECT app.create_invoice_once($1,$2,$3::jsonb,$4,$5,NULL) AS id',
    [randomUUID(), c.p.customer, JSON.stringify([serviceLine(1200), serviceLine(2401)]), day(-10), day(3)]);
  await approveInvoiceText(db, c, id!);
  await postInvoice(db, c.as('owner'), id!);
  const [line] = await db.asAdmin(q => q<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [id]));
  const credit = await owner(c, 'SELECT app.create_credit_note_once($1,$2,$3::jsonb,$4) AS id',
    [randomUUID(), id, JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }]), day(-2)]);
  await owner(c, 'SELECT app.post_credit_note_once($1,$2)', [randomUUID(), credit]);
  const f = await project(c);
  expect(f.excluded).toMatchObject([{ id: late, due: day(-1), centimes: '3601' }]);
  expect(f.weeks[0]).toMatchObject({ in: '2401', with: '12401', without: '10000' });
  expect(f.weeks[0]?.days[3]?.rows).toMatchObject([{ id, centimes: '2401' }]);
});
