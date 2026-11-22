import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});
const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) =>
  db.asUser(c.as('owner'), (q) => q<T>(sql, args));
const admin = <T extends object>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));
const date = '2026-09-01';
async function company(live = true) {
  const c = await seedInvoicing(db, randomUUID());
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  if (live) await ledgerOn(db, c.co.companyId, date);
  const [box] = await owner<{ id: string }>(c, "SELECT app.create_cash_register('Caisse') AS id");
  await owner(c, "SELECT app.post_cash_movement($1,'opening',10000000,$2)", [box!.id, date]);
  return { c, box: box!.id };
}
async function bill(c: InvoicingCo, operation = 'GOODS', gross = 600000, vat = 100000, issuedOn = date) {
  const header = {
    supplier_id: c.p.supplier,
    supplier_ref: randomUUID(),
    invoice_date: issuedOn,
    total_centimes: gross,
    vat_centimes: vat,
  };
  const lines = [{ description: 'Pose', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: 2000 }];
  const [row] = await owner<{ id: string }>(
    c,
    "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)],
  );
  await owner(c, "SELECT app.set_cgi_operation('out',$1,$2)", [row!.id, operation]);
  await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [row!.id]);
  return row!.id;
}
async function record(
  c: InvoicingCo,
  direction: 'in' | 'out',
  doc: string,
  net: number,
  fiscal: object = {},
  box: string | null = null,
  event = randomUUID(),
  day = date,
) {
  const op = direction === 'out' ? 'record_supplier_payment_once' : 'record_customer_payment_once';
  const rows = await owner<{ id: string }>(c, `SELECT app.${op}($1,$2,$3,$4,$5,'{}',$6,$7::jsonb) AS id`, [
    event,
    direction === 'out' ? c.p.supplier : c.p.customer,
    box ? 'cash' : 'transfer',
    net,
    day,
    box,
    JSON.stringify([{ document_id: doc, amount_centimes: net, fiscal }]),
  ]);
  return rows[0]!.id;
}
type Fact = {
  id: string;
  gross: number;
  net: number;
  ras: number;
  lost: number;
  recovered: number;
  reintegration_ht: number;
  arf_valid: boolean;
};
async function fact(payment: string) {
  const [row] = await admin<Fact>(
    `SELECT a.id,x.* FROM payment_allocations a,
    jsonb_to_record(a.fiscal_evidence) x(gross int,net int,ras int,lost int,recovered int,reintegration_ht int,arf_valid boolean) WHERE a.payment_id=$1`,
    [payment],
  );
  return row!;
}
const balance = async (id: string) =>
  admin<{ code: string; balance: number }>(
    `SELECT ac.code,sum(l.debit_centimes-l.credit_centimes)::int AS balance
 FROM ledger_entries e JOIN ledger_lines l ON (e.company_id,e.id)=(l.company_id,l.entry_id)
 JOIN ledger_accounts ac ON (l.company_id,l.account_id)=(ac.company_id,ac.id) WHERE e.source_id=$1 GROUP BY ac.code ORDER BY ac.code`,
    [id],
  );

it('posts the exact cash loss at settlement and declares it only once', async () => {
  const { c, box } = await company();
  const doc = await bill(c);
  const p = await record(c, 'out', doc, 600000, {}, box);
  const f = await fact(p);
  expect(f).toMatchObject({ gross: 600000, net: 600000, ras: 0, lost: 16667, recovered: 83333, reintegration_ht: 83333 });
  expect(await balance(f.id)).toEqual([
    { code: '34552', balance: -16667 },
    { code: '6165', balance: 16667 },
  ]);
  await expectLedgerClean(db, c.as('owner'));
  await owner(c, 'SELECT app.declare_vat_return_once($1,2026,9)', [randomUUID()]);
  const [filed] = await admin<{ lost: number; ded: number }>(
    `SELECT lost_centimes::int AS lost,deductible_centimes::int AS ded
       FROM vat_returns WHERE company_id=$1`,
    [c.co.companyId],
  );
  expect(filed).toEqual({ lost: 16667, ded: 83333 });
  expect(
    await admin(
      `SELECT sum(l.debit_centimes-l.credit_centimes)::int AS amount FROM ledger_lines l
   JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id) WHERE a.company_id=$1 AND a.code='6165'`,
      [c.co.companyId],
    ),
  ).toEqual([{ amount: 16667 }]);
  await expectLedgerClean(db, c.as('owner'));
});

it('checks the invoice TTC on a partial cash receipt and rolls back the payment', async () => {
  const { c, box } = await company(false);
  const doc = await bill(c, 'GOODS', 2000000, 300000);
  await expect(record(c, 'out', doc, 100, {}, box)).rejects.toThrow('seller_cash_art_193');
  expect(await admin('SELECT id FROM payments WHERE company_id=$1', [c.co.companyId])).toEqual([]);
  const payment = await record(
    c,
    'out',
    doc,
    100,
    { cash_exception: 'RAW_AGRI', exception_reference: 'Pièce 76', between_traders: false },
    box,
  );
  expect(await fact(payment)).toMatchObject({ gross: 100, lost: 0 });
});

it('verifies net cash, the supplier liability, and the reversal on the ordinary payment path', async () => {
  const { c } = await company();
  const doc = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  const key = randomUUID();
  const evidence = { gross_centimes: 120000, certificate_ref: 'RAS-200' };
  await expect(record(c, 'out', doc, 120000, evidence)).rejects.toThrow('net_settlement_mismatch');
  const payment = await record(c, 'out', doc, 100000, evidence, null, key);
  expect(await record(c, 'out', doc, 100000, evidence, null, key)).toBe(payment);
  const f = await fact(payment);
  expect(f).toMatchObject({ ras: 20000, net: 100000, gross: 120000 });
  expect(await balance(f.id)).toEqual([
    { code: '4411', balance: 20000 },
    { code: '44581', balance: -20000 },
  ]);
  const open = () => owner(c, "SELECT open_centimes::int AS remaining FROM app.document_open('out',ARRAY[$1::uuid],$2)", [doc, date]);
  expect(await open()).toEqual([{ remaining: 0 }]);
  await expectLedgerClean(db, c.as('owner'));
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3)", [randomUUID(), payment, date]);
  expect(await open()).toEqual([{ remaining: 120000 }]);
  expect((await balance(f.id)).map((x) => x.balance)).toEqual([0, 0]);
  await expectLedgerClean(db, c.as('owner'));
});

it('creates and cancels the single invoice certificate when the ledger is off and the Python service is absent', async () => {
  const { c } = await company(false);
  const doc = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(100000, 'Service', { vat_rate_bp: 2000 })], date);
  await owner(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [doc]);
  await approveInvoiceText(db, c, doc);
  await postInvoice(db, c.as('owner'), doc);
  const pay = await record(c, 'in', doc, 100000, { gross_centimes: 120000, certificate_ref: 'Client-42' });
  const f = await fact(pay);
  expect(
    await admin(
      'SELECT certificate_ref,amount_centimes::int AS amount FROM ledger_vat_withholdings WHERE settlement_allocation_id=$1',
      [f.id],
    ),
  ).toEqual([{ certificate_ref: 'Client-42', amount: 20000 }]);
  expect(await balance(f.id)).toEqual([]);
  await owner(c, "SELECT app.release_allocation_once($1,'in',$2)", [randomUUID(), f.id]);
  expect(
    await admin('SELECT cancelled_on IS NOT NULL AS reversed FROM ledger_vat_withholdings WHERE settlement_allocation_id=$1', [f.id]),
  ).toEqual([{ reversed: true }]);
});

it('rejects a future certificate on a backdated payment, accepts the 182-day certificate and expires it on the anniversary', async () => {
  const { c } = await company(false);
  for (const [issued, day, status] of [
    ['2026-03-03', '2026-09-01', 'valid'],
    ['2026-03-03', '2026-09-03', 'expired'],
    ['2026-09-04', '2026-09-01', 'missing'],
  ]) {
    expect(await owner(c, 'SELECT status FROM app.supplier_tax_certificate($1,$2)', [issued, day])).toEqual([{ status }]);
  }
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,'2026-09-04')", [c.p.supplier]);
  const doc = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  expect(await fact(await record(c, 'out', doc, 100000, { gross_centimes: 120000, certificate_ref: '09-01' }))).toMatchObject({
    ras: 20000,
    arf_valid: false,
  });
});

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes two cash settlements on separate invoices for the same supplier', async () => {
  const { c, box } = await company();
  const docs = [await bill(c, 'GOODS', 360000, 60000), await bill(c, 'GOODS', 360000, 60000)];
  const first = await openPg(db.url!);
  const second = await openPg(db.url!);
  try {
    for (const conn of [first, second]) {
      await conn.exec('BEGIN');
      await conn.exec('SET LOCAL ROLE app_user');
      await conn.query("SELECT set_config('app.user_id',$1,true),set_config('app.company_id',$2,true)", [
        c.as('owner').userId,
        c.co.companyId,
      ]);
    }
    const pay = (conn: typeof first, doc: string) =>
      conn.query("SELECT app.record_supplier_payment_once($1,$2,'cash',360000,$3,'{}',$4,$5::jsonb)", [
        randomUUID(),
        c.p.supplier,
        date,
        box,
        JSON.stringify([{ document_id: doc, amount_centimes: 360000 }]),
      ]);
    await pay(first, docs[0]!);
    const later = pay(second, docs[1]!);
    await first.exec('COMMIT');
    await later;
    await second.exec('COMMIT');
    expect(
      await admin(
        `SELECT sum((fiscal_evidence->>'eligible')::int)::int AS eligible,
      sum((fiscal_evidence->>'lost')::int)::int AS lost FROM payment_allocations WHERE company_id=$1`,
        [c.co.companyId],
      ),
    ).toEqual([{ eligible: 500000, lost: 36667 }]);
  } finally {
    await first.close();
    await second.close();
  }
});

it('uses the remaining VAT rates after a linked credit and permits settlement of a resliced allocation', async () => {
  const { c } = await company(false);
  const doc = await createInvoice(
    db,
    c.as('owner'),
    c.p.customer,
    [serviceLine(100000, 'A', { vat_rate_bp: 2000 }), serviceLine(100000, 'B', { vat_rate_bp: 1000 })],
    date,
  );
  await owner(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [doc]);
  await approveInvoiceText(db, c, doc);
  await postInvoice(db, c.as('owner'), doc);
  const [line] = await admin<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1 AND position=1', [doc]);
  const [credit] = await owner<{ id: string }>(c, 'SELECT app.create_credit_note_once($1,$2,$3::jsonb,$4) AS id', [
    randomUUID(),
    doc,
    JSON.stringify([{ invoice_line_id: line!.id, qty: 1 }]),
    date,
  ]);
  await owner(c, 'SELECT app.post_credit_note_once($1,$2)', [randomUUID(), credit!.id]);
  const received = await record(c, 'in', doc, 100000, { gross_centimes: 110000, certificate_ref: 'B-10' });
  expect(await fact(received)).toMatchObject({ ras: 10000, gross: 110000, net: 100000 });
});

it('reuses a customer certificate already journalled on 34581 and mirrors that original account on release', async () => {
  const { c } = await company();
  const doc = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(100000, 'Travaux', { vat_rate_bp: 2000 })], date);
  await owner(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [doc]);
  await approveInvoiceText(db, c, doc);
  await postInvoice(db, c.as('owner'), doc);
  const rule = async (code: string) =>
    owner(
      c,
      `SELECT app.save_ledger_rule('vat_withheld',NULL,NULL,NULL,
    (SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code=$1))`,
      [code],
    );
  await rule('34581');
  const [cert] = await owner<{ id: string }>(c, "SELECT app.record_vat_withholding_once($1,$2,20000,$3,'original-45') AS id", [
    randomUUID(),
    doc,
    date,
  ]);
  await rule('34553');
  const payment = await record(c, 'in', doc, 100000, { certificate_ref: 'original-45', gross_centimes: 120000 });
  const f = await fact(payment);
  expect(await admin('SELECT id FROM ledger_vat_withholdings WHERE settlement_allocation_id=$1', [f.id])).toEqual([{ id: cert!.id }]);
  expect(await balance(cert!.id)).toEqual([
    { code: '3421', balance: -20000 },
    { code: '34581', balance: 20000 },
  ]);
  await expect(
    owner(c, "SELECT app.record_vat_withholding_once($1,$2,20000,$3,'original-45')", [randomUUID(), doc, date]),
  ).rejects.toThrow('document_linked');
  await owner(c, "SELECT app.release_allocation_once($1,'in',$2)", [randomUUID(), f.id]);
  expect(await balance(cert!.id)).toEqual([
    { code: '3421', balance: 0 },
    { code: '34581', balance: 0 },
  ]);
  await expectLedgerClean(db, c.as('owner'));
});

it('leaves the correct daily allowance for the earlier of two cash advances allocated in reverse order', async () => {
  const { c, box } = await company(false);
  const advance = async () =>
    (
      await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'cash',360000,$3,'{}',$4,'[]'::jsonb) AS id", [
        randomUUID(),
        c.p.supplier,
        date,
        box,
      ])
    )[0]!.id;
  const first = await advance();
  const later = await advance();
  const allocate = async (payment: string) =>
    owner(c, "SELECT app.allocate_payment_once($1,'out',$2,$3,360000)", [
      randomUUID(),
      payment,
      await bill(c, 'GOODS', 360000, 60000),
    ]);
  await allocate(later);
  await allocate(first);
  const allowance = async (payment: string) =>
    admin("SELECT (fiscal_evidence->>'eligible')::int AS eligible FROM payment_allocations WHERE payment_id=$1", [payment]);
  expect(await allowance(first)).toEqual([{ eligible: 360000 }]);
  expect(await allowance(later)).toEqual([{ eligible: 140000 }]);
});

it('evaluates an advance against the ARF at payment and dates the certificate to the invoice application', async () => {
  const { c } = await company(false);
  const doc = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,'2026-03-01')", [c.p.supplier]);
  const advanced = await record(c, 'out', doc, 120000, {}, null, randomUUID(), '2026-08-31');
  expect(await fact(advanced)).toMatchObject({ ras: 0, arf_valid: true });
  const sale = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(100000, 'Pose', { vat_rate_bp: 2000 })], date);
  await owner(c, "SELECT app.set_cgi_operation('in',$1,'EQUIPMENT_WORKS')", [sale]);
  await approveInvoiceText(db, c, sale);
  await postInvoice(db, c.as('owner'), sale);
  const receipt = await record(
    c,
    'in',
    sale,
    100000,
    { gross_centimes: 120000, certificate_ref: 'ADV-4' },
    null,
    randomUUID(),
    '2026-08-31',
  );
  const allocation = await fact(receipt);
  expect(
    await admin('SELECT withheld_on::text AS day FROM ledger_vat_withholdings WHERE settlement_allocation_id=$1', [allocation.id]),
  ).toEqual([{ day: date }]);
});

it('assesses a new settlement on a prior-year invoice from its frozen VAT and the actual payment date', async () => {
  const { c, box } = await company(false);
  const purchase = await bill(c, 'GOODS', 600000, 100000, '2025-12-28');
  const cash = await record(c, 'out', purchase, 600000, {}, box);
  expect(await fact(cash)).toMatchObject({ gross: 600000, recovered: 83333, lost: 16667 });
  const works = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000, '2025-12-30');
  const net = await record(c, 'out', works, 100000, { gross_centimes: 120000, certificate_ref: 'Y-117' });
  expect(await fact(net)).toMatchObject({ gross: 120000, net: 100000, ras: 20000 });
});
