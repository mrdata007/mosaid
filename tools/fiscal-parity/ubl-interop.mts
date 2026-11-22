import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { validatedInvoiceToUbl } from '../../api/src/einvoice/validate.js';
import { createTestDb, MIGRATIONS_DIR } from '../../db/src/testing.js';
import { migrate } from '../../db/src/migrate.js';
import { seedInvoicing, createInvoice, approveInvoiceText, postInvoice, serviceLine } from '../../db/test/fixtures/invoicing.js';
const phase1Migrations = process.argv[2];
if (!phase1Migrations || !process.env.TEST_DATABASE_URL) throw new Error('Supply the Phase 1 migration directory and a PostgreSQL test URL.');
const t = await createTestDb(resolve(phase1Migrations));
try {
  const applied = await migrate(t.db, MIGRATIONS_DIR);
  assert.ok(applied.includes('0329'));
  assert.ok(!applied.includes('0543'));
  assert.deepEqual(await migrate(t.db, resolve(phase1Migrations)), []);
  assert.deepEqual(await migrate(t.db, MIGRATIONS_DIR), []);
  const co = await seedInvoicing(t, 'Intégration des deux versions');
  const owner = co.as('owner');
  await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  const doc = await createInvoice(t, owner, co.p.customer, [serviceLine(100000, 'Travaux', { vat_rate_bp: 2000 })], '2026-09-01');
  await t.asUser(owner, (q) => q("SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [doc]));
  await approveInvoiceText(t, co, doc);
  await postInvoice(t, owner, doc);
  const event = randomUUID();
  const pay = () =>
    t.asUser(owner, (q) =>
      q("SELECT app.record_customer_payment_once($1,$2,'transfer',100000,'2026-09-01','{}',NULL,$3::jsonb) AS id", [
        event,
        co.p.customer,
        JSON.stringify([
          { document_id: doc, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'RAS-117-CASE' } },
        ]),
      ]),
    );
  assert.deepEqual(await pay(), await pay());
  const source = async () => (await t.asUser(owner, (q) => q('SELECT app.invoice_ubl_source($1) AS source', [doc])))[0].source;
  const invoice = await source();
  assert.equal(invoice.rasWithholdings.length, 1);
  assert.equal(invoice.rasWithholdings[0].amountCentimes, 20000);
  const xml = await validatedInvoiceToUbl(invoice);
  assert.match(xml, /<cac:WithholdingTaxTotal>/);
  assert.match(xml, /<cbc:PayableAmount currencyID="MAD">1000\.00<\/cbc:PayableAmount>/);
  const alloc = (await t.asAdmin((q) => q('SELECT id FROM payment_allocations WHERE invoice_id=$1', [doc])))[0].id;
  await t.asUser(owner, (q) => q("SELECT app.release_allocation_once($1,'in',$2)", [randomUUID(), alloc]));
  const after = await validatedInvoiceToUbl(await source());
  assert.doesNotMatch(after, /<cac:WithholdingTaxTotal>/);
  assert.match(after, /<cbc:PayableAmount currencyID="MAD">1200\.00<\/cbc:PayableAmount>/);
  console.log(
    'Ledger off: one native RAS certificate, payable MAD 1000.00. After release: MAD 1200.00. Both production XMLs passed offline UBL 2.1 XSD.',
  );
} finally {
  await t.db.close();
}
