import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, ledgerOn, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.db.close(); });

const start = '2026-01-01';
const oldCertificate = '2026-01-31';
const renewedCertificate = '2026-09-01';

function fixtures(db: TestDb) {
  const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) =>
    db.asUser(c.as('owner'), (q) => q<T>(sql, args));

  async function company(name: string) {
    const c = await seedInvoicing(db, name);
    await db.asAdmin((q) => q("UPDATE companies SET prices_include_vat=false WHERE id=$1", [c.co.companyId]));
    await owner(c, "SELECT app.set_company_cost_basis('ht')");
    await ledgerOn(db, c.co.companyId, start);
    return c;
  }

  function setCertificate(c: InvoicingCo, party: 'supplier' | 'company', issued: string | null, change?: 'renewal' | 'correction') {
    const args = [party, party === 'supplier' ? c.p.supplier : c.co.companyId, issued];
    return change === undefined
      ? owner(c, "SELECT app.set_cgi_party($1,$2,'PRIVATE_ASSUJETTI',true,NULL,$3)", args)
      : owner(c, "SELECT app.set_cgi_party($1,$2,'PRIVATE_ASSUJETTI',true,NULL,$3,$4)", [...args, change]);
  }

  async function bill(c: InvoicingCo) {
    const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: start, total_centimes: 120000, vat_centimes: 20000 };
    const lines = [{ description: 'Fourniture test', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }];
    const [row] = await owner<{ id: string }>(c,
      "SELECT app.propose_supplier_invoice($1,'scan/test.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [randomUUID(), JSON.stringify(header), JSON.stringify(lines)]);
    await owner(c, "SELECT app.set_cgi_operation('out',$1,'EQUIPMENT_WORKS')", [row!.id]);
    await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [row!.id]);
    return row!.id;
  }

  async function salesInvoice(c: InvoicingCo) {
    const id = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(100000)], start);
    await owner(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [id]);
    await approveInvoiceText(db, c, id);
    await postInvoice(db, c.as('owner'), id);
    return id;
  }

  async function settle(c: InvoicingCo, direction: 'in' | 'out', doc: string, paidOn: string, arf: string | null, valid: boolean) {
    const op = direction === 'out' ? 'record_supplier_payment_once' : 'record_customer_payment_once';
    const net = valid ? 120000 : 100000;
    const fiscal = valid ? {} : { gross_centimes: 120000, certificate_ref: 'RET-TEST' };
    const [payment] = await owner<{ id: string }>(c, `SELECT app.${op}($1,$2,'transfer',$3,$4,'{}',NULL,$5::jsonb) AS id`, [
      randomUUID(), direction === 'out' ? c.p.supplier : c.p.customer, net, paidOn,
      JSON.stringify([{ document_id: doc, amount_centimes: net, fiscal }]),
    ]);
    const evidence = await db.asAdmin((q) => q(
      `SELECT fiscal_evidence->'terms'->>'arf_issued_on' AS issued,
              (fiscal_evidence->>'arf_valid')::boolean AS valid, (fiscal_evidence->>'ras')::int AS ras
         FROM payment_allocations WHERE company_id=$1 AND payment_id=$2`, [c.co.companyId, payment!.id]));
    expect(evidence).toEqual([{ issued: arf, valid, ras: valid ? 0 : 20000 }]);
    return payment!.id;
  }

  return { owner, company, setCertificate, bill, salesInvoice, settle };
}

it('resolves the supplier ARF by payment day across the ordinary partner and CGI setters', async () => {
  const { owner, company, setCertificate, bill, settle } = fixtures(db);
  const c = await company('Historique fournisseur test');
  const latestCertificate = '2026-10-01';
  await setCertificate(c, 'supplier', oldCertificate);
  await owner(c, "SELECT app.update_supplier($1,jsonb_build_object('tax_certificate_date',$2::text,'tax_certificate_change','renewal'))", [c.p.supplier, renewedCertificate]);
  await setCertificate(c, 'supplier', latestCertificate, 'renewal');
  await expect(setCertificate(c, 'supplier', '9999-01-01')).rejects.toThrow('invalid_event');
  await expect(owner(c, "SELECT app.update_supplier($1,jsonb_build_object('tax_certificate_date','9999-01-01'))",
    [c.p.supplier])).rejects.toThrow('invalid_event');

  await settle(c, 'out', await bill(c), '2026-01-30', null, false);
  await settle(c, 'out', await bill(c), '2026-07-30', oldCertificate, true);
  await settle(c, 'out', await bill(c), '2026-07-31', oldCertificate, false);
  await settle(c, 'out', await bill(c), renewedCertificate, renewedCertificate, true);
  await settle(c, 'out', await bill(c), latestCertificate, latestCertificate, true);
  await expectLedgerClean(db, c.as('owner'));
});

it('keeps an older certificate that lasts longer than its early renewal (1613)', async () => {
  const { owner, company, setCertificate, bill, settle } = fixtures(db);
  const [saved] = await db.asAdmin((q) => q<{ def: string }>("SELECT pg_get_functiondef('app.today()'::regprocedure) AS def"));
  await db.db.exec(`CREATE OR REPLACE FUNCTION app.today() RETURNS date LANGUAGE sql STABLE
    SET search_path = app, public, pg_temp AS $$ SELECT DATE '2027-12-31' $$`);
  try {
    const inForce = async (c: InvoicingCo, day: string) => (await owner<{ issued: string | null }>(c,
      'SELECT app.supplier_certificate_in_force($1,$2)::text AS issued', [c.p.supplier, day]))[0]!.issued;

    // Valid until 29 June 2027; the renewal of 5 January 2027 only until 4 April 2027.
    const c = await company('Renouvellement anticipe test');
    await setCertificate(c, 'supplier', '2026-12-31');
    await setCertificate(c, 'supplier', '2027-01-05', 'renewal');
    await settle(c, 'out', await bill(c), '2026-12-30', null, false); // before both
    await settle(c, 'out', await bill(c), '2027-01-04', '2026-12-31', true); // between the two
    await settle(c, 'out', await bill(c), '2027-04-20', '2026-12-31', true);
    await settle(c, 'out', await bill(c), '2027-06-29', '2026-12-31', true);
    await settle(c, 'out', await bill(c), '2027-06-30', '2026-12-31', false);
    expect(await inForce(c, '2027-04-20')).toBe('2026-12-31');
    expect(await inForce(c, '2027-06-30')).toBe('2027-01-05'); // nothing valid: the current one is shown
    // A normal renewal takes over.
    await setCertificate(c, 'supplier', '2027-07-01', 'renewal');
    await settle(c, 'out', await bill(c), '2027-07-01', '2027-07-01', true);
    await settle(c, 'out', await bill(c), '2027-09-28', '2027-07-01', true);
    await settle(c, 'out', await bill(c), '2027-09-29', '2027-07-01', false);
    expect(await inForce(c, '2027-09-28')).toBe('2027-07-01');
    await expectLedgerClean(db, c.as('owner'));

    // A retracted certificate (correction) is never used, even when it would last longer.
    const r = await company('Attestation retiree test');
    await setCertificate(r, 'supplier', '2026-12-31');
    await setCertificate(r, 'supplier', '2027-01-05', 'correction');
    await settle(r, 'out', await bill(r), '2027-04-04', '2027-01-05', true);
    await settle(r, 'out', await bill(r), '2027-04-20', '2027-01-05', false);
    expect(await inForce(r, '2027-04-20')).toBe('2027-01-05');

    // Another company sees nothing.
    expect((await owner<{ issued: string | null }>(r, 'SELECT app.supplier_certificate_in_force($1,$2)::text AS issued',
      [c.p.supplier, '2027-04-20']))[0]!.issued).toBeNull();
  } finally {
    await db.db.exec(saved!.def);
  }
});

it('resolves the seller company ARF for backdated receipts and honors an end-of-month expiry', async () => {
  const { company, setCertificate, salesInvoice, settle } = fixtures(db);
  const c = await company('Historique vendeur test');
  const marchCertificate = '2026-03-31';
  const octoberCertificate = '2026-10-01';
  await setCertificate(c, 'company', marchCertificate);
  await setCertificate(c, 'company', octoberCertificate, 'renewal');
  await expect(setCertificate(c, 'company', '9999-01-01')).rejects.toThrow('invalid_event');

  await settle(c, 'in', await salesInvoice(c), '2026-03-30', null, false);
  await settle(c, 'in', await salesInvoice(c), '2026-09-29', marchCertificate, true);
  await settle(c, 'in', await salesInvoice(c), '2026-09-30', marchCertificate, false);
  await settle(c, 'in', await salesInvoice(c), octoberCertificate, octoberCertificate, true);
  await expectLedgerClean(db, c.as('owner'));
});

it('retracts a mistaken later seller date without changing frozen settlements', async () => {
  const { company, setCertificate, salesInvoice, settle } = fixtures(db);
  const c = await company('Correction vendeur test');
  await setCertificate(c, 'company', '2026-09-01');
  const payment = await settle(c, 'in', await salesInvoice(c), '2026-09-15', '2026-09-01', true);
  const evidence = async () => db.db.query('SELECT fiscal_evidence FROM payment_allocations WHERE payment_id=$1', [payment]);
  const frozen = await evidence();
  await setCertificate(c, 'company', '2026-01-31', 'correction');
  await settle(c, 'in', await salesInvoice(c), '2026-10-01', '2026-01-31', false);
  expect(await evidence()).toEqual(frozen);
  await setCertificate(c, 'company', '2026-09-01', 'renewal');
  await settle(c, 'in', await salesInvoice(c), '2026-10-02', '2026-09-01', true);
  await expectLedgerClean(db, c.as('owner'));
});

it('retracts a corrected or cleared supplier date while keeping genuine older renewals', async () => {
  const { owner, company, setCertificate, bill, settle } = fixtures(db);
  const c = await company('Correction fournisseur test');
  await setCertificate(c, 'supplier', '2026-06-01');
  await setCertificate(c, 'supplier', '2026-09-01', 'renewal');
  const partnerEdit = (fields: object) => owner(c, 'SELECT app.update_supplier($1,$2::jsonb)', [c.p.supplier, JSON.stringify(fields)]);
  await expect(partnerEdit({ tax_certificate_change: 'correction' })).rejects.toThrow('invalid_event');
  await partnerEdit({ tax_certificate_date: '2026-09-15', tax_certificate_change: 'correction' });
  await settle(c, 'out', await bill(c), '2026-09-10', '2026-06-01', true);
  await settle(c, 'out', await bill(c), '2026-09-15', '2026-09-15', true);
  await setCertificate(c, 'supplier', '2026-09-25', 'correction');
  await partnerEdit({ tax_certificate_date: null, tax_certificate_change: 'correction' });
  await settle(c, 'out', await bill(c), '2026-10-01', '2026-06-01', true);
  await setCertificate(c, 'supplier', '2026-09-01', 'renewal');
  await settle(c, 'out', await bill(c), '2026-10-02', '2026-09-01', true);
  expect(await db.db.query(
    `SELECT old_row->>'retracted' AS before,new_row->>'retracted' AS after
       FROM audit_log WHERE company_id=$1 AND table_name='cgi_arf_history'
        AND new_row->>'issued_on'='2026-09-01' ORDER BY id`, [c.co.companyId],
  )).toEqual([{ before: null, after: 'true' }, { before: 'true', after: 'false' }]);
  await expectLedgerClean(db, c.as('owner'));
});

it('requires a reason on existing certificate changes and on re-entry after clearing', async () => {
  const { owner, company, setCertificate } = fixtures(db);
  const c = await company('Motifs ARF test');
  const edit = (fields: object) => owner(c, 'SELECT app.update_supplier($1,$2::jsonb)', [c.p.supplier, JSON.stringify(fields)]);
  await setCertificate(c, 'company', '2026-06-01');
  await setCertificate(c, 'supplier', '2026-06-01');
  await setCertificate(c, 'company', '2026-06-01');
  await edit({ phone: '0522000000' });
  await expect(setCertificate(c, 'company', '2026-07-01')).rejects.toThrow('arf_change_reason_required');
  await expect(setCertificate(c, 'supplier', '2026-05-01')).rejects.toThrow('arf_change_reason_required');
  await expect(edit({ tax_certificate_date: null })).rejects.toThrow('arf_change_reason_required');
  await edit({ tax_certificate_date: null, tax_certificate_change: 'correction' });
  await expect(edit({ tax_certificate_date: '2026-06-01' })).rejects.toThrow('arf_change_reason_required');
  await edit({ tax_certificate_date: '2026-06-01', tax_certificate_change: 'correction' });
  await edit({ tax_certificate_date: '2026-06-01', tax_certificate_change: 'correction' });
  expect(await db.db.query(
    `SELECT new_row->>'reason' AS reason,new_row->>'prior_issued_on' AS prior,new_row->>'new_issued_on' AS next
       FROM audit_log WHERE company_id=$1 AND table_name='cgi_arf_changes' ORDER BY id`, [c.co.companyId],
  )).toEqual([
    { reason: 'correction', prior: '2026-06-01', next: null },
    { reason: 'correction', prior: null, next: '2026-06-01' },
  ]);
  await expectLedgerClean(db, c.as('owner'));
});

it('preserves preview certificates and records subsequent renewals without crossing tenants', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cgi-arf-preview-'));
  const settlement = '0328_locked_payment_settlement.sql';
  const journals = '0329_settlement_journals_and_vat.sql';
  const reasons = '0330_arf_change_reason.sql';
  let preview: TestDb | undefined;
  try {
    const copy = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(dir, name));
    readdirSync(MIGRATIONS_DIR)
      .filter((name) => /^\d{4}_.*\.sql$/.test(name) && (name < settlement || name >= '0400'))
      .forEach(copy);
    preview = await createTestDb(dir);
    const { owner, company, setCertificate, bill, salesInvoice, settle } = fixtures(preview);
    const a = await company('Dossier ARF A');
    const b = await company('Dossier ARF B');

    // The ordinary partner could renew before the published fiscal preview.
    await owner(a, "SELECT app.update_supplier($1,jsonb_build_object('tax_certificate_date','2026-03-03'))", [a.p.supplier]);
    await owner(a, "SELECT app.update_supplier($1,jsonb_build_object('tax_certificate_date','2026-04-03'))", [a.p.supplier]);
    copyFileSync(fileURLToPath(new URL('./fixtures/0328-preview.sql', import.meta.url)), join(dir, settlement));
    expect(await migrate(preview.db, dir)).toEqual(['0328']);
    // Published preview fiscal setters for supplier and company.
    await setCertificate(a, 'supplier', '2026-06-03');
    await setCertificate(a, 'supplier', '2026-07-03');
    await setCertificate(a, 'company', '2026-02-03');
    await setCertificate(a, 'company', '2026-07-03');
    await setCertificate(b, 'supplier', '2026-01-03');
    await setCertificate(b, 'supplier', '2026-07-03');
    await setCertificate(b, 'company', '2026-01-03');
    await setCertificate(b, 'company', '2026-07-03');
    await setCertificate(b, 'company', '2026-09-01');
    await setCertificate(b, 'company', '2026-01-03');
    await setCertificate(b, 'supplier', '2026-09-02');
    await setCertificate(b, 'supplier', null);
    expect(await preview.db.query("SELECT to_regclass('app.cgi_arf_history') IS NULL AS absent")).toEqual([{ absent: true }]);

    copy(settlement);
    copy(journals);
    expect(await migrate(preview.db, dir)).toEqual(['0328', '0329']);
    // The first reviewed release still accepted implicit renewals. Even though
    // it stored a history row, its evidence did not distinguish the reason.
    const signed = await settle(a, 'out', await bill(a), '2026-07-04', '2026-07-03', true);
    const frozen = () => preview!.db.query('SELECT fiscal_evidence FROM payment_allocations WHERE payment_id=$1', [signed]);
    const before = await frozen();
    await setCertificate(a, 'supplier', '2026-08-03');
    copy(reasons);
    expect(await migrate(preview.db, dir)).toEqual(['0330']);
    expect(await migrate(preview.db, dir)).toEqual([]);
    expect(await frozen()).toEqual(before);
    const history = (c: InvoicingCo) => preview!.db.query<{ supplier: string | null; issued: string; retracted: boolean }>(
      'SELECT supplier_id AS supplier,issued_on::text AS issued,retracted FROM app.cgi_arf_history WHERE company_id=$1 ORDER BY supplier_id NULLS FIRST,issued_on',
      [c.co.companyId],
    );
    expect(await history(a)).toEqual([{ supplier: a.p.supplier, issued: '2026-07-03', retracted: false }]);
    expect(await history(b)).toEqual([]);
    await expect(owner(a, 'SELECT issued_on FROM app.cgi_arf_history')).rejects.toThrow('permission denied');

    // A date-only audit entry cannot establish that a displaced certificate was renewed.
    await settle(a, 'out', await bill(a), '2026-07-02', null, false);
    await settle(a, 'in', await salesInvoice(a), '2026-07-02', null, false);
    await settle(a, 'out', await bill(a), '2026-08-02', null, false);
    await settle(b, 'out', await bill(b), '2026-03-02', null, false);
    await settle(b, 'in', await salesInvoice(b), '2026-02-02', '2026-01-03', true);

    await setCertificate(a, 'supplier', '2026-09-03', 'renewal');
    await setCertificate(a, 'company', '2026-09-03', 'renewal');
    await settle(a, 'out', await bill(a), '2026-08-04', '2026-08-03', true);
    await settle(a, 'in', await salesInvoice(a), '2026-08-03', '2026-07-03', true);
    await settle(b, 'in', await salesInvoice(b), '2026-10-02', '2026-01-03', false);
    await expectLedgerClean(preview, a.as('owner'));
    await expect(setCertificate(b, 'supplier', '2026-09-02')).rejects.toThrow('arf_change_reason_required');
    await setCertificate(b, 'supplier', '2026-09-02', 'correction');
    await expectLedgerClean(preview, b.as('owner'));
  } finally {
    try { await preview?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
