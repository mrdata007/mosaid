// Upgrade a filed PR #10 company to L2 using the original migration files and public posting operations.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, ledgerOn, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { addZeroRateEvidence, approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine } from './fixtures/invoicing.js';

async function withPreL2(run: (t: TestDb) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-before-0324-'));
  try {
    for (const file of await readdir(MIGRATIONS_DIR)) {
      if (file.endsWith('.sql') && !file.startsWith('0324_')) await copyFile(join(MIGRATIONS_DIR, file), join(dir, file));
    }
    const t = await createTestDb(dir);
    try {
      await run(t);
    } finally {
      await t.db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('0324 keeps filed Article 92 and applies issued Article 91 to backdated and future receipts', () => withPreL2(async (t) => {
  const c = await seedInvoicing(t, 'Atelier historique');
  await ledgerOn(t, c.co.companyId, '2025-03-01');
  const invoice = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(30000, 'Prestation', { vat_rate_bp: 0 })], '2025-03-02');
  await addZeroRateEvidence(t, c.as('office'), invoice, '91');
  await approveInvoiceText(t, c, invoice);
  await postInvoice(t, c.as('office'), invoice);
  const pay = (date: string) => t.asUser(c.as('office'), (q) => q(
    "SELECT app.record_customer_payment($1, 'transfer', 10000, $2, '{}', NULL, $3::jsonb, NULL, NULL)",
    [c.p.customer, date, JSON.stringify([{ document_id: invoice, amount_centimes: 10000 }])],
  ));
  const declare = (month: number) => t.asUser(c.as('owner'), (q) => q(
    'SELECT app.declare_vat_return_once($1, 2025, $2)', [randomUUID(), month],
  ));
  const bases = (month: number) => t.asUser(c.as('owner'), (q) => q(
    "SELECT line, base_centimes::text AS base FROM app.ledger_vat_return(2025,$1) WHERE side='collected' AND line LIKE 'exempt:%' ORDER BY line", [month],
  ));
  const filed = () => t.asAdmin(q => q('SELECT * FROM vat_returns WHERE company_id=$1 AND period_no=3', [c.co.companyId]));
  const source = () => t.asAdmin(q => q('SELECT vat_exemption_article, vat_exemption_reference, vat_exemption_note FROM invoice_lines WHERE invoice_id=$1', [invoice]));
  await pay('2025-03-15');
  await declare(3);
  expect(await bases(3)).toEqual([{ line: 'exempt:art92_with_deduction', base: '10000' }]);
  const march = await filed();
  const evidence = await source();
  await pay('2025-03-20'); // backdated, entered after the March declaration but before 0324

  expect(await migrate(t.db, MIGRATIONS_DIR)).toEqual(['0324']);
  expect(await filed()).toEqual(march);
  expect(await source()).toEqual(evidence);
  expect(await bases(4)).toEqual([{ line: 'exempt:art91_without_deduction', base: '10000' }]);
  await declare(4);
  await pay('2025-05-04');
  expect(await bases(5)).toEqual([{ line: 'exempt:art91_without_deduction', base: '10000' }]);
  await declare(5);
  expect(await bases(6)).toEqual([]);
  expect(await filed()).toEqual(march);
  await expectLedgerClean(t, c.as('owner'));
}), 180000);

it('0324 proves partial zero-rate transfers and warns on an unprovable mixed filed bucket while permitting filing', () => withPreL2(async (t) => {
  const prepare = async (history: 'traced' | 'mixed' | 'unpaid') => {
    const simple = history === 'traced';
    const c = await seedInvoicing(t, `Atelier ${history}`);
    await ledgerOn(t, c.co.companyId, '2025-03-01');
    const create = async (article: '91' | '94', date: string, mixed = false) => {
      const lines = [serviceLine(20000, 'Prestation', { vat_rate_bp: 0 })];
      if (mixed) lines.push(serviceLine(10000, 'Pose', { vat_rate_bp: 2000 }));
      const inv = await createInvoice(t, c.as('office'), c.p.customer, lines, date);
      await addZeroRateEvidence(t, c.as('office'), inv, article);
      await approveInvoiceText(t, c, inv);
      await postInvoice(t, c.as('office'), inv);
      return inv;
    };
    const a = await create('91','2025-03-02',!simple);
    const b = await create('94','2025-03-03');
    const pay = (inv: string, amount: number, date: string) => t.asUser(c.as('office'), q => q(
      "SELECT app.record_customer_payment($1,'transfer',$2,$3,'{}',NULL,$4::jsonb,NULL,NULL)",
      [c.p.customer, amount, date, JSON.stringify([{ document_id: inv, amount_centimes: amount }])],
    ));
    const declare = (month: number) => t.asUser(c.as('owner'), q => q('SELECT app.declare_vat_return_once($1,2025,$2)', [randomUUID(),month]));
    const report = (month: number) => t.asUser(c.as('owner'), q => q(
      "SELECT side,line,base_centimes::text AS base,flag FROM app.ledger_vat_return(2025,$1) WHERE line LIKE 'exempt:%' ORDER BY side,line", [month],
    ));
    if (history !== 'unpaid') {
      await pay(a,simple ? 4000 : 6000,'2025-03-05'); // mixed TTC is 30,000, including 20,000 at zero rate
      await pay(b,6000,'2025-03-06');
    }
    await declare(3);
    const filed = await report(3);
    expect(filed).toMatchObject(history === 'unpaid' ? [] : [{ line: 'exempt:art92_with_deduction', base: '10000' }]);
    await pay(b,1000,'2025-03-07'); // unseen by March, recognized in April
    return { c, a, b, filed, report, declare, create, pay };
  };

  const traced = await prepare('traced');
  const review = await prepare('mixed');
  const unpaid = await prepare('unpaid');
  await migrate(t.db, MIGRATIONS_DIR);
  expect(await unpaid.report(3)).toEqual([]);
  expect(await unpaid.report(4)).toEqual([{ side: 'collected', line: 'exempt:art94_suspension', base: '1000', flag: null }]);
  await unpaid.declare(4);
  expect(await traced.report(3)).toEqual(traced.filed);
  expect(await review.report(3)).toEqual(review.filed);
  expect(await traced.report(4)).toMatchObject([{ side: 'collected', line: 'exempt:art94_suspension', base: '1000' }]);
  expect(await review.report(4)).toMatchObject([
    { side: 'collected', line: 'exempt:art92_with_deduction', base: '1000' },
    { side: 'flag', line: 'exempt:art92_with_deduction', flag: 'sales_exemption_history_review' },
  ]);
  const warning = (inv: string) => t.asUser(review.c.as('owner'), q => q(
    'SELECT app.ledger_sales_basis_review(id) AS kind FROM invoice_lines WHERE invoice_id=$1 AND vat_rate_bp=0', [inv],
  ));
  expect(await warning(review.b)).toEqual([{ kind: 'art92_with_deduction' }]);
  const fresh = await review.create('91','2025-04-02');
  await review.pay(fresh,3000,'2025-04-03');
  expect(await warning(fresh)).toEqual([{ kind: null }]);
  expect(await review.report(4)).toEqual(expect.arrayContaining([
    expect.objectContaining({ side: 'collected', line: 'exempt:art91_without_deduction', base: '3000' }),
  ]));
  await review.declare(4);
  await traced.declare(4);
  expect(await review.report(3)).toEqual(review.filed);
  await expectLedgerClean(t, traced.c.as('owner'));
  await expectLedgerClean(t, review.c.as('owner'));
  await expectLedgerClean(t, unpaid.c.as('owner'));
}), 180000);
