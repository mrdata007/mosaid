import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, ledgerOn, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { seedInvoicing } from './fixtures/invoicing.js';

const forceFilingDate = (db: TestDb) => db.db.exec(`CREATE OR REPLACE FUNCTION app.today() RETURNS date
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$ SELECT DATE '2026-12-01' $$`);

it.each(['charge only', 'shared VAT account', 'dual filed classes'] as const)(
  'keeps posted deductions and class until a genuine reversal (%s)', { timeout: 120_000 }, async (caseName) => {
  const dir = mkdtempSync(join(tmpdir(), 'posted-vat-account-'));
  let database: TestDb | undefined;
  try {
    for (const name of readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{4}_.*\.sql$/.test(name) && name !== '0331_vat_posted_account_history.sql')) {
      copyFileSync(join(MIGRATIONS_DIR, name), join(dir, name));
    }
    const db = database = await createTestDb(dir);
    await forceFilingDate(db);
    const shared = caseName === 'shared VAT account';
    const dual = caseName === 'dual filed classes';
    const year = dual ? 2025 : 2026;
    const purchaseDay = `${year}-09-01`;
    const c = await seedInvoicing(db, 'TVA compte historique');
    const owner = c.as('owner');
    const sql = <T extends object>(statement: string, params: unknown[] = []) =>
      db.asUser(owner, (q) => q<T>(statement, params));
    const admin = <T extends object>(statement: string, params: unknown[] = []) =>
      db.asAdmin((q) => q<T>(statement, params));
    await admin("UPDATE suppliers SET tax_id='12233' WHERE company_id=$1 AND id=$2", [c.co.companyId, c.p.supplier]);
    await sql("SELECT app.set_company_cost_basis('ht')");
    await ledgerOn(db, c.co.companyId, purchaseDay);
    const [account] = await sql<{ id: string }>(
      `SELECT app.save_ledger_account(NULL,'{"code":"345528","name":"TVA charges 10 %"}') AS id`,
    );
    await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,$1)", [account!.id]);
    if (shared) await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,$1)", [account!.id]);
    if (dual) {
      const [separate] = await sql<{ id: string }>(
        `SELECT app.save_ledger_account(NULL,'{"code":"345518","name":"TVA immobilisations 10 %"}') AS id`,
      );
      await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,$1)", [separate!.id]);
      // Keep the original asset account eligible under the old reader after its 10% rule is reassigned.
      await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,700,$1)", [separate!.id]);
    }
    const gross = dual ? 770000 : 550000;
    const vat = dual ? 70000 : 50000;
    const lines = [{ description: 'Achat', line_total_centimes: 550000, vat_centimes: 50000, vat_rate_bp: 1000 }];
    if (dual) lines.push({ description: 'Immobilisation', line_total_centimes: 220000, vat_centimes: 20000, vat_rate_bp: 1000 });
    const [bill] = await sql<{ id: string }>(
      "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [
        randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'TVA-10', invoice_date: purchaseDay,
          total_centimes: gross, vat_centimes: vat }),
        JSON.stringify(lines),
      ],
    );
    if (dual) {
      const [asset] = await admin<{ id: string }>("SELECT id FROM ledger_accounts WHERE company_id=$1 AND code='2332'", [c.co.companyId]);
      const [line] = await admin<{ id: string }>('SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1 AND position=2', [bill!.id]);
      await sql('SELECT app.set_bill_line_account_once($1,$2,$3,true)', [randomUUID(),line!.id,asset!.id]);
    }
    await sql('SELECT app.confirm_supplier_invoice($1)', [bill!.id]);
    if (dual) await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,$1)", [account!.id]);
    if (shared) {
      const [charge] = await admin<{ id: string }>("SELECT id FROM ledger_accounts WHERE company_id=$1 AND code='6145'", [c.co.companyId]);
      const [category] = await admin<{ id: string }>(
        "INSERT INTO expense_categories(company_id,name,icon) VALUES($1,'Charge','test.png') RETURNING id", [c.co.companyId],
      );
      await sql("SELECT app.save_ledger_rule('expense_default','expense_category',$1,NULL,$2)", [category!.id,charge!.id]);
      const [expense] = await sql<{ id: string }>("SELECT app.propose_expense($1,'scan/e.jpg',NULL,$2::jsonb) AS id", [
        randomUUID(), JSON.stringify({ total_centimes:110000,vat_centimes:10000,vat_rate_bp:1000,
          expense_date:purchaseDay,supplier_id:c.p.supplier,category_id:category!.id,paid_from:'bank' }),
      ]);
      await sql("SELECT app.confirm_expense_once($1,$2,'{}')", [randomUUID(),expense!.id]);
    }
    const [payment] = await sql<{ id: string }>(
      "SELECT app.record_supplier_payment_once($1,$2,'transfer',$3,$4,'{}',NULL,$5::jsonb) AS id",
      [randomUUID(), c.p.supplier, gross, purchaseDay, JSON.stringify([{ document_id: bill!.id, amount_centimes: gross }])],
    );
    const file = (month: number) => sql('SELECT app.declare_vat_return_once($1,$2,$3)', [randomUUID(),year,month]);
    await file(9);
    const signature = () => admin<{ freeze: string }>(
      `SELECT jsonb_build_array(to_jsonb(r),to_jsonb(e),
          (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM ledger_lines l
           WHERE (l.company_id,l.entry_id)=(r.company_id,r.entry_id)))::text AS freeze
       FROM vat_returns r JOIN ledger_entries e ON (e.company_id,e.id)=(r.company_id,r.entry_id)
       WHERE r.company_id=$1 AND r.period_no=9`, [c.co.companyId],
    );
    const totals = () => admin(
      `SELECT period_no AS month,deductible_centimes::int AS deductible,lost_centimes::int AS lost,
              entry_id IS NOT NULL AS posted FROM vat_returns WHERE company_id=$1 ORDER BY period_no`, [c.co.companyId],
    );
    const frozen = await signature();
    const september = { month: 9, deductible: vat + (shared ? 10000 : 0), lost: 0, posted: true };
    expect(await totals()).toEqual([september]);
    const deductions = (month: number) => admin(`SELECT x.kind,x.assets,x.vat::int AS vat FROM vat_returns r
      CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) x(kind text,assets boolean,vat bigint)
      WHERE r.company_id=$1 AND r.period_no=$2 ORDER BY x.kind,x.assets`, [c.co.companyId,month]);
    const originalRows = dual
      ? [{ kind:'bill',assets:false,vat:20000 }, { kind:'bill',assets:true,vat:50000 }]
      : [{ kind:'bill',assets:shared,vat:50000 }, ...(shared ? [{kind:'expense',assets:true,vat:10000}] : [])];
    expect(await deductions(9)).toEqual(originalRows);
    await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,NULL)");
    if (shared || dual) await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,NULL)");
    if (dual) await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,700,NULL)");
    if (caseName === 'charge only') {
      expect(await sql("SELECT vat_centimes::int AS vat FROM app.ledger_vat_return($1,10) WHERE side='total' AND line='deductible'", [year]))
        .toEqual([{ vat: -50000 }]);
    }
    expect(await migrate(db.db, MIGRATIONS_DIR)).toEqual(['0331']);
    expect(await signature()).toEqual(frozen);
    expect(await sql(`SELECT line FROM app.ledger_vat_return($1,10)
      WHERE (side IN ('deductible','lost') OR (side='total' AND line='deductible'))
        AND (base_centimes<>0 OR vat_centimes<>0)`, [year])).toEqual([]);
    await file(10);
    const october = { month: 10, deductible: 0, lost: 0, posted: false };
    expect(await totals()).toEqual([september, october]);
    expect(await deductions(10)).toEqual([]);
    if (dual) {
      // A genuine later credit to the capitalized line retains its historic filed charge bucket.
      const [credit] = await sql<{ id: string }>(
        "SELECT app.propose_supplier_invoice($1,'scan/c.jpg',NULL,$2::jsonb,$3::jsonb,'credit_note') AS id",
        [
          randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'AV-TVA', corrects_id:bill!.id,
            invoice_date:`${year}-11-01`, total_centimes:22000, vat_centimes:2000 }),
          JSON.stringify([{ description:'Immobilisation', line_total_centimes:22000, vat_centimes:2000, vat_rate_bp:1000 }]),
        ],
      );
      const [line] = await admin<{ id: string }>(
        'SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1', [credit!.id],
      );
      const [original] = await admin<{ id: string }>(
        'SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1 AND position=2', [bill!.id],
      );
      await sql('SELECT app.update_supplier_invoice($1,NULL,NULL,$2::jsonb)', [
        credit!.id, JSON.stringify([{ line_id:line!.id, original_line_id:original!.id }]),
      ]);
      await sql('SELECT app.confirm_supplier_invoice($1)',[credit!.id]);
      await file(11);
      expect(await totals()).toEqual([september, october, { month: 11, deductible: -2000, lost: 0, posted: true }]);
      expect(await deductions(11)).toEqual([{ kind:'bill',assets:false,vat:-2000 }]);
    } else {
      await sql("SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3)", [randomUUID(), payment!.id,`${year}-11-01`]);
      await file(11);
      expect(await totals()).toEqual([september, october, { month: 11, deductible: -vat, lost: 0, posted: true }]);
      expect(await deductions(11)).toEqual(originalRows.filter((row) => row.kind==='bill').map((row) => ({...row,vat:-row.vat})));
    }
    expect(await signature()).toEqual(frozen);
    await expectLedgerClean(db, owner);
  } finally {
    await database?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['separate accounts', 'shared account'] as const)(
  'keeps fresh same-rate expense and bill buckets after account reuse (%s)', { timeout: 120_000 }, async (kind) => {
  const db = await createTestDb();
  try {
    await forceFilingDate(db);
    const c = await seedInvoicing(db, 'TVA charges et immobilisations');
    const owner = c.as('owner');
    const sql = <T extends object>(statement: string, params: unknown[] = []) =>
      db.asUser(owner, (q) => q<T>(statement, params));
    const admin = <T extends object>(statement: string, params: unknown[] = []) =>
      db.asAdmin((q) => q<T>(statement, params));
    const addAccount = async (code: string) => (await sql<{ id: string }>(
      'SELECT app.save_ledger_account(NULL,$1::jsonb) AS id', [JSON.stringify({ code, name: 'TVA 10 % ' + code })],
    ))[0]!.id;
    const charges = await addAccount('345528');
    const assets = kind === 'shared account' ? charges : await addAccount('345518');
    await admin("UPDATE suppliers SET tax_id='12233' WHERE company_id=$1 AND id=$2", [c.co.companyId, c.p.supplier]);
    await sql("SELECT app.set_company_cost_basis('ht')");
    await ledgerOn(db,c.co.companyId,'2026-09-01');
    await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,$1)", [charges]);
    await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,$1)", [assets]);
    const [fixedAsset] = await admin<{ id: string }>("SELECT id FROM ledger_accounts WHERE company_id=$1 AND code='2332'", [c.co.companyId]);
    const [category] = await admin<{ id: string }>(
      "INSERT INTO expense_categories(company_id,name,icon) VALUES($1,'Équipement','test.png') RETURNING id", [c.co.companyId],
    );
    await sql("SELECT app.save_ledger_rule('expense_default','expense_category',$1,NULL,$2)", [category!.id, fixedAsset!.id]);
    const headers = {
      supplier_id: c.p.supplier, supplier_ref: 'TVA-2', invoice_date: '2026-09-01', total_centimes: 220000, vat_centimes: 20000,
    };
    const [bill] = await sql<{ id: string }>(
      "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [
        randomUUID(), JSON.stringify(headers),
        JSON.stringify(['Charge','Immobilisation'].map(description =>
          ({description,line_total_centimes:110000,vat_centimes:10000,vat_rate_bp:1000}))),
      ],
    );
    const [assetLine] = await admin<{ id: string }>('SELECT id FROM supplier_invoice_lines WHERE supplier_invoice_id=$1 AND position=2',[bill!.id]);
    await sql('SELECT app.set_bill_line_account_once($1,$2,$3,true)', [randomUUID(), assetLine!.id, fixedAsset!.id]);
    await sql('SELECT app.confirm_supplier_invoice($1)', [bill!.id]);

    const expense = {
      total_centimes:110000,vat_centimes:10000,vat_rate_bp:1000,expense_date:'2026-09-01',
      supplier_id:c.p.supplier,category_id:category!.id,paid_from:'bank',
    };
    const [draft] = await sql<{ id: string }>(
      "SELECT app.propose_expense($1,'scan/e.jpg',NULL,$2::jsonb) AS id", [randomUUID(), JSON.stringify(expense)],
    );
    await sql("SELECT app.confirm_expense_once($1,$2,'{}')", [randomUUID(), draft!.id]);
    const pay = (day: string) => sql(
      "SELECT app.record_supplier_payment_once($1,$2,'transfer',110000,$3,'{}',NULL,$4::jsonb)",
      [randomUUID(), c.p.supplier, day, JSON.stringify([{ document_id:bill!.id, amount_centimes:110000 }])],
    );
    const file = (m: number) => sql('SELECT app.declare_vat_return_once($1,2026,$2)', [randomUUID(),m]);
    const rows = (m: number) => admin(`SELECT x.kind,x.assets,x.vat::int AS vat FROM vat_returns r
      CROSS JOIN LATERAL jsonb_to_recordset(r.deductions) x(kind text,assets boolean,vat bigint)
      WHERE r.company_id=$1 AND r.period_no=$2 ORDER BY x.kind,x.assets`, [c.co.companyId,m]);
    await pay('2026-09-02');
    await file(9);
    const september = [
      { kind:'bill', assets:false, vat:5000 }, { kind:'bill', assets:true, vat:5000 }, { kind:'expense', assets:true, vat:10000 },
    ];
    expect(await rows(9)).toEqual(september);

    await sql("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,NULL)");
    await sql("SELECT app.save_ledger_rule('vat_deductible_assets',NULL,NULL,1000,$1)", [charges]);
    await pay('2026-10-02');
    await file(10);
    expect(await rows(10)).toEqual([{ kind:'bill',assets:false,vat:5000 },{ kind:'bill',assets:true,vat:5000 }]);
    expect(await rows(9)).toEqual(september);
    await expectLedgerClean(db, owner);
  } finally {
    await db.db.close();
  }
});
