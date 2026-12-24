import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
  // Allow filing the current test month after a real void, with the source's real timestamp.
  await db.db.exec(`CREATE OR REPLACE FUNCTION app.today() RETURNS date
    LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
      SELECT coalesce(nullif(current_setting('test.cgi_filing_day', true), '')::date,
                      (now() AT TIME ZONE 'Africa/Casablanca')::date)
    $$`);
});
afterAll(async () => {
  await db.db.close();
});
const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) =>
  db.asUser(c.as('owner'), (q) => q<T>(sql, args));
const admin = <T extends object>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));
const date = '2026-09-01';
async function company(live = true, booksStart = date) {
  const c = await seedInvoicing(db, randomUUID());
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  if (live) await ledgerOn(db, c.co.companyId, booksStart);
  const [box] = await owner<{ id: string }>(c, "SELECT app.create_cash_register('Caisse') AS id");
  await owner(c, "SELECT app.post_cash_movement($1,'opening',10000000,$2)", [box!.id, booksStart]);
  return { c, box: box!.id };
}
async function bill(c: InvoicingCo, operation = 'GOODS', gross = 600000, vat = 100000, issuedOn = date, vatRate = 2000) {
  const header = {
    supplier_id: c.p.supplier,
    supplier_ref: randomUUID(),
    invoice_date: issuedOn,
    total_centimes: gross,
    vat_centimes: vat,
  };
  const lines = [{ description: 'Pose', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: vatRate }];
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
  const { c, box } = await company();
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
  await expectLedgerClean(db, c.as('owner'));
});

it('allows ordinary large cash and backdated settlements while the ledger is off', async () => {
  const { c, box } = await company(false);
  const doc = await bill(c, 'GOODS', 2000000, 300000, '2026-08-01');
  await record(c, 'out', doc, 100, {}, box, randomUUID(), '2026-09-02');
  await expect(record(c, 'out', doc, 200, {}, box, randomUUID(), date)).resolves.toBeTruthy();
  expect(await admin('SELECT id FROM ledger_entries WHERE company_id=$1', [c.co.companyId])).toEqual([]);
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

it('withholds the VAT of a works supplier in 2027 when the certificate is 100 days old, not when it is 80 days old (1611)', async () => {
  const settle = async (operation: string, issued: string, paid: string, gross = 120000, vat = 20000) => {
    const [row] = await admin<{ r: { ras: number; ras_bp: number; net: number; arf_valid: boolean } }>(
      `SELECT app._cgi_settlement(jsonb_build_array(jsonb_build_object('gross',$4::bigint,'vat',$5::bigint,'rate_bp',2000)),
         jsonb_build_object('direction','out','method','transfer','operation',$1::text,'buyer_kind','PRIVATE_ASSUJETTI',
           'seller_kind','INDIVIDUAL_SUPPLIER','arf_issued_on',$2::text,'paid_on',$3::text), '{}'::jsonb, $4::bigint) AS r`,
      [operation, issued, paid, gross, vat],
    );
    return row!.r;
  };
  // 2027-06-01 minus 100 and 80 days; then the last valid and the first expired day.
  expect(await settle('EQUIPMENT_WORKS', '2027-02-21', '2027-06-01')).toMatchObject({ ras_bp: 10000, ras: 20000, net: 100000, arf_valid: false });
  expect(await settle('EQUIPMENT_WORKS', '2027-03-13', '2027-06-01')).toMatchObject({ ras_bp: 0, ras: 0, net: 120000, arf_valid: true });
  expect(await settle('EQUIPMENT_WORKS', '2027-01-01', '2027-03-31')).toMatchObject({ ras: 0, arf_valid: true });
  expect(await settle('EQUIPMENT_WORKS', '2027-01-01', '2027-04-01')).toMatchObject({ ras: 20000, arf_valid: false });
  // Issued in 2026: still six months, also for a payment in 2027 (152 days old here).
  expect(await settle('EQUIPMENT_WORKS', '2026-12-31', '2027-06-01')).toMatchObject({ ras: 0, arf_valid: true });
  // Services (art. 117-V, above the 5 000 DH of the small ones) follow the same certificate.
  expect(await settle('LISTED_SERVICE', '2027-02-21', '2027-06-01', 1200000, 200000)).toMatchObject({ ras_bp: 10000, ras: 200000, arf_valid: false });
  expect(await settle('LISTED_SERVICE', '2027-03-13', '2027-06-01', 1200000, 200000)).toMatchObject({ ras_bp: 7500, ras: 150000, arf_valid: true });
});

it('does not count a documented bank deposit as cash from 1 January 2027 (1613)', async () => {
  const settle = async (paid: string, fiscal: object, used = { cash_today: 0, cash_month: 0 }, direction = 'out') => {
    const [row] = await admin<{ r: { eligible: number; recovered: number; lost: number; reintegration_ht: number; cash_counted: boolean } }>(
      `SELECT app._cgi_settlement(jsonb_build_array(jsonb_build_object('gross',600000,'vat',100000,'rate_bp',2000)),
         jsonb_build_object('direction',$1::text,'method','cash','operation','GOODS','buyer_kind','PRIVATE_ASSUJETTI',
           'seller_kind','PRIVATE_ASSUJETTI','paid_on',$2::text) || $3::jsonb, $4::jsonb, 600000) AS r`,
      [direction, paid, JSON.stringify(fiscal), JSON.stringify(used)],
    );
    return row!.r;
  };
  const deposit = { cash_exception: 'DEPOT_BANCAIRE_JUSTIFIE', exception_reference: 'Dép-3' };
  const agri = { cash_exception: 'RAW_AGRI', exception_reference: 'PV-7' };
  const counted = { eligible: 500000, recovered: 83333, lost: 16667, reintegration_ht: 83333, cash_counted: true };
  const spared = { eligible: 600000, recovered: 100000, lost: 0, reintegration_ht: 0, cash_counted: false };

  expect(await settle('2026-12-31', deposit)).toMatchObject(counted);
  expect(await settle('2027-01-01', deposit)).toMatchObject(spared);
  // The ceilings already used up by other payments change nothing for the deposit.
  expect(await settle('2027-01-01', deposit, { cash_today: 500000, cash_month: 5000000 })).toMatchObject(spared);
  expect(await settle('2026-12-31', deposit, { cash_today: 500000, cash_month: 5000000 })).toMatchObject({ eligible: 0, recovered: 0, lost: 100000 });
  // Without its reference, or with another reason, it is ordinary cash.
  expect(await settle('2027-01-01', { ...deposit, exception_reference: ' ' })).toMatchObject(counted);
  expect(await settle('2027-01-01', { cash_exception: 'DEPOT_BANCAIRE_JUSTIFIE' })).toMatchObject(counted);
  expect(await settle('2027-01-01', { cash_exception: 'RETURNED_CHECK', exception_reference: 'Ch-12' })).toMatchObject(counted);
  expect(await settle('2027-01-01', {})).toMatchObject(counted);
  // Raw agricultural products: as before, on both sides of the date.
  for (const paid of ['2026-12-31', '2027-01-01']) {
    expect(await settle(paid, agri)).toMatchObject(spared);
    expect(await settle(paid, { ...agri, exception_reference: '' })).toMatchObject(counted);
  }
});

it('leaves the whole ceiling to a cash payment made the same day as a documented deposit (1613)', async () => {
  const deposit = { cash_exception: 'DEPOT_BANCAIRE_JUSTIFIE', exception_reference: 'Dép-3' };
  await db.db.exec("SET test.cgi_filing_day='2027-01-20'");
  try {
    const { c, box } = await company();
    const pay = async (day: string, fiscal: object, gross = 600000, vat = 100000) =>
      fact(await record(c, 'out', await bill(c, 'GOODS', gross, vat), gross, fiscal, box, randomUUID(), day));
    // 2026: the deposit loses the part above 5 000 DH and uses up the day.
    expect(await pay('2026-12-31', deposit)).toMatchObject({ recovered: 83333, lost: 16667 });
    expect(await pay('2026-12-31', {}, 120000, 20000)).toMatchObject({ recovered: 0, lost: 20000 });
    // 2027: it loses nothing, and cash of the same day still has its own 5 000 DH.
    expect(await pay('2027-01-04', deposit)).toMatchObject({ recovered: 100000, lost: 0, reintegration_ht: 0 });
    expect(await pay('2027-01-04', {}, 360000, 60000)).toMatchObject({ recovered: 60000, lost: 0 });
    // Order does not matter: a deposit after cash of 3 600 DH; the next cash has the 1 400 DH that are left.
    expect(await pay('2027-01-04', deposit)).toMatchObject({ recovered: 100000, lost: 0 });
    expect(await pay('2027-01-04', {}, 360000, 60000)).toMatchObject({ recovered: 23333, lost: 36667 });
    // Without its reference the deposit is cash and uses the day.
    expect(await pay('2027-01-05', { cash_exception: 'DEPOT_BANCAIRE_JUSTIFIE' })).toMatchObject({ recovered: 83333, lost: 16667 });
    expect(await pay('2027-01-05', {}, 120000, 20000)).toMatchObject({ recovered: 0, lost: 20000 });
    // The month: 14 400 DH of cash so far (3 600 + 3 600 + 6 000 + 1 200), the two deposits are not in it.
    const [month] = await admin<{ used: number }>(
      `SELECT sum((fiscal_evidence->>'gross')::int)::int AS used FROM payment_allocations
        WHERE company_id=$1 AND (fiscal_evidence->>'cash_counted')::boolean AND fiscal_evidence->'terms'->>'paid_on' >= '2027-01-01'`,
      [c.co.companyId],
    );
    expect(month).toEqual({ used: 1440000 });
    await expectLedgerClean(db, c.as('owner'));
  } finally {
    await db.db.exec('RESET test.cgi_filing_day');
  }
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
  await expectLedgerClean(db, c.as('owner'));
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

async function expenseDraft(c: InvoicingCo, box: string, total = 360000, vat = 60000, day = date) {
  const [category] = await admin<{ id: string }>(
    'INSERT INTO expense_categories(company_id,name,icon) VALUES($1,$2,\'test.png\') RETURNING id',
    [c.co.companyId, randomUUID()],
  );
  await owner(c, `SELECT app.save_ledger_rule('expense_default','expense_category',$1,NULL,
      (SELECT id FROM public.ledger_accounts WHERE company_id=$2 AND code='6145'),true)`, [category!.id, c.co.companyId]);
  const fields = { category_id: category!.id, supplier_id: c.p.supplier, expense_date: day, total_centimes: total,
    vat_centimes: vat, vat_rate_bp: 2000, paid_from: 'cash', cash_register_id: box };
  const [expense] = await owner<{ id: string }>(
    c, "SELECT app.propose_expense($1,'scan/f.jpg',NULL,$2::jsonb) AS id", [randomUUID(), JSON.stringify(fields)],
  );
  return expense!.id;
}
const confirmExpense = (c: InvoicingCo,id: string,event = randomUUID()) =>
  owner(c, "SELECT app.confirm_expense_once($1,$2,'{}') AS id", [event,id]);
const expenseFacts = async (expense: string) =>
  (await admin<{ facts: { eligible: number; recovered: number; lost: number; reintegration_ht: number } }>(
    'SELECT cash_fiscal_evidence AS facts FROM expenses WHERE id=$1', [expense],
  ))[0]!.facts;

it('a late cash expense and its fiscal adjustment move to the same open day', async () => {
  const { c, box } = await company();
  const expense = await expenseDraft(c, box, 600000, 100000, '2026-09-12');
  await lockPeriodForTest(db, c.co.companyId, 2026, 9);
  await confirmExpense(c, expense);
  expect(await admin(`SELECT source_type, entry_date::text AS posted, doc_date::text AS original
    FROM ledger_entries WHERE company_id=$1 AND source_id=$2 ORDER BY source_type`, [c.co.companyId, expense]))
    .toEqual([
      { source_type: 'expense', posted: '2026-10-01', original: '2026-09-12' },
      { source_type: 'fiscal_expense', posted: '2026-10-01', original: '2026-09-12' },
    ]);
  expect(await expenseFacts(expense)).toMatchObject({ recovered: 83333, lost: 16667 });
});

it('shares the cash cap with expenses in both orders, keeps exact evidence on replay and voids the posted loss', async () => {
  const { c, box } = await company();
  const doc = await bill(c, 'GOODS', 360000, 60000);
  const expense = await expenseDraft(c, box);
  await record(c, 'out', doc, 360000, {}, box);
  const event = randomUUID();
  await confirmExpense(c, expense, event);
  await confirmExpense(c, expense, event);
  expect(await expenseFacts(expense)).toMatchObject({ eligible: 140000, recovered: 23333, lost: 36667, reintegration_ht: 183333 });
  expect(await admin(`SELECT a.code,sum(l.debit_centimes-l.credit_centimes)::int AS amount
      FROM ledger_entries e JOIN ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id)
      JOIN ledger_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id)
      WHERE e.source_type='fiscal_expense' AND e.source_id=$1 GROUP BY a.code ORDER BY a.code`, [expense]))
    .toEqual([{ code: '34552', amount: -36667 }, { code: '6165', amount: 36667 }]);
  await expectLedgerClean(db, c.as('owner'));
  await owner(c, 'SELECT app.declare_vat_return_once($1,2026,9)', [randomUUID()]);
  expect(await admin('SELECT lost_centimes::int AS loss,deductible_centimes::int AS ded FROM vat_returns WHERE company_id=$1',
    [c.co.companyId])).toEqual([{ loss: 36667, ded: 83333 }]);
  expect(await admin(`SELECT sum(l.debit_centimes-l.credit_centimes)::int AS amount
      FROM ledger_lines l JOIN ledger_accounts a ON (l.company_id,l.account_id)=(a.company_id,a.id)
      WHERE l.company_id=$1 AND a.code='6165'`, [c.co.companyId])).toEqual([{ amount: 36667 }]);
  await owner(c, 'SELECT app.cancel_expense_once($1,$2,$3)', [randomUUID(),expense,'Correction ticket']);
  expect(await expenseFacts(expense)).toMatchObject({ lost: 36667 });
  expect(await admin(`SELECT source_event FROM ledger_entries WHERE source_type='fiscal_expense'
      AND source_id=$1 ORDER BY source_event`, [expense])).toEqual([{ source_event: 'cancel' }, { source_event: 'confirm' }]);
  expect(await admin(`SELECT d.vat::int, d.lost::int FROM jsonb_to_recordset(
      app._ledger_vat_ded_period($1,DATE '2026-10-01',app.today())) d(doc uuid, vat bigint, lost bigint)
      WHERE d.doc=$2`, [c.co.companyId,expense])).toEqual([{ vat: -60000, lost: -36667 }]);
  await expectLedgerClean(db, c.as('owner'));

  const reverseOrder = await company();
  const expFirst = await expenseDraft(reverseOrder.c, reverseOrder.box);
  await confirmExpense(reverseOrder.c, expFirst);
  const billNext = await bill(reverseOrder.c, 'GOODS', 360000, 60000);
  const payNext = await record(reverseOrder.c, 'out', billNext, 360000, {}, reverseOrder.box);
  expect(await expenseFacts(expFirst)).toMatchObject({ recovered: 60000, lost: 0 });
  expect(await fact(payNext)).toMatchObject({ recovered: 23333, lost: 36667 });
  await expectLedgerClean(db, reverseOrder.c.as('owner'));
});

it('protects a cash advance reserved before a same-day expense and applies the monthly cap', async () => {
  const { c, box } = await company();
  const recordAdvance = async (amount: number, day: string) =>
    (await owner<{ id: string }>(c,
      "SELECT app.record_supplier_payment_once($1,$2,'cash',$3,$4,'{}',$5,'[]') AS id",
      [randomUUID(), c.p.supplier, amount, day, box],
    ))[0]!.id;
  const advance = await recordAdvance(360000,date);
  const expense = await expenseDraft(c,box);
  await confirmExpense(c,expense);
  const doc = await bill(c,'GOODS',360000,60000);
  await owner(c,"SELECT app.allocate_payment_once($1,'out',$2,$3,360000)",[randomUUID(),advance,doc]);
  expect(await expenseFacts(expense)).toMatchObject({ eligible: 140000, lost: 36667 });
  expect(await fact(advance)).toMatchObject({ recovered: 60000, lost: 0 });
  // Gross actual payments and expenses consume the calendar-month cap, even above the daily cap.
  for (let day = 2; day <= 10; day++) {
    await recordAdvance(460000, `2026-09-${String(day).padStart(2,'0')}`);
  }
  const monthly = await expenseDraft(c,box,360000,60000,'2026-09-11');
  await confirmExpense(c,monthly);
  expect(await expenseFacts(monthly)).toMatchObject({ eligible: 140000, recovered: 23333, lost: 36667 });
  await expectLedgerClean(db,c.as('owner'));
});

it.skipIf(!process.env.TEST_DATABASE_URL)('serializes a cash expense and a supplier payment across transactions', async () => {
  const { c, box } = await company();
  const expense = await expenseDraft(c, box);
  const doc = await bill(c, 'GOODS', 360000, 60000);
  const first = await openPg(db.url!);
  const second = await openPg(db.url!);
  try {
    for (const conn of [first, second]) {
      await conn.exec('BEGIN');
      await conn.exec('SET LOCAL ROLE app_user');
      // 1320: the test harness is the operator (superuser login): the database PIN gates let it through, as asUser does
      await conn.query("SELECT set_config('app.user_id',$1,true),set_config('app.company_id',$2,true),set_config('app.pin_operator','on',true)", [
        c.as('owner').userId, c.co.companyId,
      ]);
    }
    await first.query("SELECT app.confirm_expense_once($1,$2,'{}')", [randomUUID(), expense]);
    const pending = second.query<{ id: string }>(
      "SELECT app.record_supplier_payment_once($1,$2,'cash',360000,$3,'{}',$4,$5::jsonb) AS id",
      [randomUUID(), c.p.supplier, date, box, JSON.stringify([{ document_id: doc, amount_centimes: 360000 }])],
    );
    await first.exec('COMMIT');
    const [payment] = await pending;
    await second.exec('COMMIT');
    expect(await expenseFacts(expense)).toMatchObject({ eligible: 360000, lost: 0 });
    expect(await fact(payment!.id)).toMatchObject({ recovered: 23333, lost: 36667 });
    await expectLedgerClean(db, c.as('owner'));
  } finally {
    await first.close();
    await second.close();
  }
});
const filingBalances = (c: InvoicingCo, until: string) =>
  admin<{ code: string; balance: number }>(`SELECT a.code,coalesce(sum(l.debit_centimes-l.credit_centimes),0)::int AS balance
      FROM ledger_accounts a LEFT JOIN ledger_lines l ON (l.company_id,l.account_id)=(a.company_id,a.id)
       AND l.entry_date<=$2
      WHERE a.company_id=$1 AND a.code IN ('34552','6165') GROUP BY a.code ORDER BY a.code`,
    [c.co.companyId, until]);
const filed = (c: InvoicingCo) => admin(`SELECT period_start::text AS period, deductible_centimes::int AS deductible,
       lost_centimes::int AS lost FROM vat_returns WHERE company_id=$1 ORDER BY period_start`, [c.co.companyId]);
const filingOffsets = (c: InvoicingCo) => admin(
  `SELECT cardinality(c.entry_ids) AS count
     FROM vat_returns r JOIN app.vat_cash_loss_receipts c ON (c.company_id,c.return_id)=(r.company_id,r.id)
    WHERE r.company_id=$1 ORDER BY r.period_start`,
  [c.co.companyId],
);
const testMonth = async () => (await admin<{ previous: string; current: string; next: string; following: string }>(`
  SELECT (m-interval '1 month')::date::text AS previous,m::date::text AS current,(m+interval '1 month')::date::text AS next,
         (m+interval '2 months')::date::text AS following
  FROM (SELECT date_trunc('month',app.today()) m) x`))[0]!;
const fileMonth = (c: InvoicingCo, period: string, filingDay: string) => db.asUser(c.as('owner'), async (q) => {
  await q("SELECT set_config('test.cgi_filing_day',$1,true)",[filingDay]);
  await q('SELECT app.declare_vat_return_once($1,$2,$3)',[randomUUID(),Number(period.slice(0,4)),Number(period.slice(5,7))]);
});

it.each(['expense','bill'] as const)('accounts once for cash loss when a %s becomes eligible after filing', async (kind) => {
  const months = await testMonth();
  const { c, box } = await company(true,months.previous);
  if (kind === 'expense') {
    const id = await expenseDraft(c,box,600000,100000,months.previous);
    await confirmExpense(c,id);
  } else {
    const doc = await bill(c,'GOODS',600000,100000,months.previous);
    await record(c,'out',doc,600000,{},box,randomUUID(),months.previous);
  }
  await admin('UPDATE suppliers SET tax_id=NULL WHERE id=$1',[c.p.supplier]);
  await fileMonth(c,months.previous,months.current);
  expect(await filingBalances(c,months.current)).toEqual([{ code:'34552',balance:0 }, { code:'6165',balance:100000 }]);
  const first = { period: months.previous, deductible: 0, lost: 100000 };
  expect(await filed(c)).toEqual([first]);

  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1",[c.p.supplier]);
  await fileMonth(c,months.current,months.next);
  const second = { period: months.current, deductible: 83333, lost: -83333 };
  expect(await filed(c)).toEqual([first,second]);
  expect(await filingBalances(c,months.next)).toEqual([{ code:'34552',balance:0 }, { code:'6165',balance:16667 }]);

  await admin('UPDATE suppliers SET tax_id=NULL WHERE id=$1',[c.p.supplier]);
  await fileMonth(c,months.next,months.following);
  expect(await filed(c)).toEqual([first,second,{ period: months.next, deductible: -83333, lost: 83333 }]);
  expect(await filingBalances(c,months.following)).toEqual([{ code:'34552',balance:0 }, { code:'6165',balance:100000 }]);
  expect(await filingOffsets(c)).toEqual([{ count: 1 }, { count: 0 }, { count: 0 }]);
  await expectLedgerClean(db,c.as('owner'));
});

it.each(['expense','bill'] as const)('reverses an already filed cash loss when the excluded %s payment is voided', async (kind) => {
  const months = await testMonth();
  const { c, box } = await company(true,months.previous);
  let id: string;
  if (kind === 'expense') {
    id = await expenseDraft(c,box,600000,100000,months.previous);
    await confirmExpense(c,id);
  } else {
    const doc = await bill(c,'GOODS',600000,100000,months.previous);
    id = await record(c,'out',doc,600000,{},box,randomUUID(),months.previous);
  }
  await admin('UPDATE suppliers SET tax_id=NULL WHERE id=$1',[c.p.supplier]);
  await fileMonth(c,months.previous,months.current);
  const first = { period: months.previous, deductible: 0, lost: 100000 };
  expect(await filed(c)).toEqual([first]);
  expect(await filingBalances(c,months.current)).toEqual([{ code:'34552',balance:0 }, { code:'6165',balance:100000 }]);

  if (kind === 'expense') {
    await owner(c,'SELECT app.cancel_expense_once($1,$2,$3)',[randomUUID(),id,'Correction ticket']);
  } else {
    await owner(c,"SELECT app.set_payment_status_once($1,$2,'out','cancelled',$3)",[randomUUID(),id,months.current]);
  }
  await fileMonth(c,months.current,months.next);
  expect(await filed(c)).toEqual([first,{ period: months.current, deductible: 0, lost: -100000 }]);
  expect(await filingBalances(c,months.next)).toEqual([{ code:'34552',balance:kind==='expense' ? 0 : 100000 }, { code:'6165',balance:0 }]);
  expect(await filingOffsets(c)).toEqual([{ count: 1 }, { count: 1 }]);
  await expectLedgerClean(db,c.as('owner'));
});

it('reconciles an excluded published-preview bill once, alongside a previously offset bill on a replaced rule', async () => {
  const { c, box } = await company();
  const [other] = await admin<{ id: string }>(`INSERT INTO suppliers
      (company_id,name,photo_path,legal_name,ice,tax_id,city,legal_rev,created_by)
      VALUES($1,'Fournisseur 2','test/partner.jpg','Fournisseur 2 SARL','000000000000004','12244','Casablanca',1,$2)
      RETURNING id`, [c.co.companyId, c.as('owner').userId]);
  const included: InvoicingCo = { ...c, p: { ...c.p, supplier: other!.id } };
  const [alternate] = await owner<{ id: string }>(c, `SELECT app.save_ledger_account(NULL,
      '{"code":"345528","name":"TVA charges taux réduit"}'::jsonb) AS id`);
  await owner(c, "SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,$1)",[alternate!.id]);
  // Keep the account in the live VAT model after removing the original 10% mapping.
  await owner(c, "SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,700,$1)",[alternate!.id]);
  const excludedBill = await bill(c,'GOODS',600000,100000);
  await record(c,'out',excludedBill,600000,{},box);
  const includedBill = await bill(included,'GOODS',550000,50000,date,1000);
  await record(included,'out',includedBill,550000,{},box);
  await admin('UPDATE suppliers SET tax_id=NULL WHERE id=$1',[c.p.supplier]);

  const [repaired] = await admin<{ definition: string }>(
    "SELECT pg_get_functiondef('app.declare_vat_return_once(uuid,integer,integer)'::regprocedure) AS definition",
  );
  const preview = readFileSync(new URL('./fixtures/0329-preview-filer.sql',import.meta.url),'utf8');
  await db.db.exec(preview);
  try {
    await db.asUser(c.as('owner'), async (q) => {
      await q("SELECT set_config('test.cgi_filing_day','2026-10-01',true)");
      await q('SELECT app.declare_vat_return_once($1,2026,9)',[randomUUID()]);
      // Deliberately share declared_at's transaction timestamp. Audit identity orders the deletion.
      await q("SELECT app.save_ledger_rule('vat_deductible',NULL,NULL,1000,NULL)");
    });
  } finally {
    await db.db.exec(repaired!.definition);
  }
  const legacy = await admin(`SELECT to_jsonb(r)::text AS signed FROM vat_returns r WHERE r.company_id=$1`, [c.co.companyId]);
  const balances = () => admin(`SELECT a.code,coalesce(sum(l.debit_centimes-l.credit_centimes),0)::int AS balance
      FROM ledger_accounts a LEFT JOIN ledger_lines l ON (l.company_id,l.account_id)=(a.company_id,a.id)
      WHERE a.company_id=$1 AND a.code IN ('34552','345528','6165') GROUP BY a.code ORDER BY a.code`, [c.co.companyId]);
  expect(await balances()).toEqual([
    { code: '34552', balance: -16667 }, { code: '345528', balance: 0 }, { code: '6165', balance: 121212 },
  ]);

  await fileMonth(c,'2026-10-01','2026-11-01');
  expect(await balances()).toEqual([
    { code: '34552', balance: 0 }, { code: '345528', balance: 0 }, { code: '6165', balance: 104545 },
  ]);
  expect(await filed(c)).toEqual([
    { period: '2026-09-01', deductible: 45455, lost: 104545 },
    { period: '2026-10-01', deductible: 0, lost: 0 },
  ]);
  await fileMonth(c,'2026-11-01','2026-12-01');
  expect(await filingOffsets(c)).toEqual([{ count: 2 }, { count: 0 }]);
  expect(await balances()).toEqual([
    { code: '34552', balance: 0 }, { code: '345528', balance: 0 }, { code: '6165', balance: 104545 },
  ]);
  expect(await admin(`SELECT to_jsonb(r)::text AS signed FROM vat_returns r
     WHERE r.company_id=$1 AND r.period_start=DATE '2026-09-01'`, [c.co.companyId])).toEqual(legacy);
  await expectLedgerClean(db,c.as('owner'));
});

const evidence = async (payment: string) =>
  (await admin<{ ras_due_bp: number | null; ras_required: boolean; art_193_warning: boolean; ras: number }>(
    `SELECT (fiscal_evidence->>'ras_due_bp')::int AS ras_due_bp,(fiscal_evidence->>'ras_required')::boolean AS ras_required,
            (fiscal_evidence->>'art_193_warning')::boolean AS art_193_warning,(fiscal_evidence->>'ras')::int AS ras
       FROM payment_allocations WHERE payment_id=$1`,
    [payment],
  ))[0]!;
/** « Règlement à recalculer »: the notes on a payment whose stored result another one, typed or undone after it, would change. */
const recheck = async (c: InvoicingCo, payment: string) =>
  (await owner<{ body: string }>(c, "SELECT body FROM app.record_thread('payment',$1,NULL,NULL,50,'à recalculer')", [payment])).map((n) => n.body);
const TYPED = expect.stringMatching(/^Règlement à recalculer : le paiement \d+\/\d+ du \d\d\/\d\d\/\d{4} a été enregistré après lui\. Annulez ce règlement/);
const UNLINKED = expect.stringContaining("Règlement à recalculer : l'affectation du paiement ");
const CANCELLED = expect.stringContaining(' a été annulé après lui.');

/** A supplier cash payment with no allocation (an advance). */
async function advance(c: InvoicingCo, box: string, amount: number, day: string, event = randomUUID()) {
  const [row] = await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'cash',$3,$4::date,'{}',$5,'[]')::text AS id", [
    event, c.p.supplier, amount, day, box,
  ]);
  return row!.id;
}
const allocateNoted = (c: InvoicingCo, direction: 'in' | 'out', payment: string, doc: string, amount: number, fiscal: object = {}, event = randomUUID()) =>
  owner<{ id: string }>(c, 'SELECT app.allocate_payment_noted($1,$2,$3,$4,$5,$6::jsonb)::text AS id', [
    event, direction, payment, doc, amount, JSON.stringify(fiscal),
  ]);
const warning = async (c: InvoicingCo, event: string) =>
  (await owner<{ w: boolean }>(c, 'SELECT art_193_warning AS w FROM app.payment_write_warning($1)', [event]))[0]!.w;

it('1c: ledger off, Art. 117 RAS is evidence only (net = paid); an unknown rate is stored as null, not 0', async () => {
  const { c } = await company(false);
  const works = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  const w = await record(c, 'out', works, 120000);
  expect(await fact(w)).toMatchObject({ gross: 120000, net: 120000, ras: 0 });
  expect(await evidence(w)).toMatchObject({ ras_due_bp: 10000, ras_required: false });
  // MAD 6,000 listed service, private buyer, no closed turnover: the rate is unknown.
  const service = await bill(c, 'LISTED_SERVICE');
  const s = await record(c, 'out', service, 600000);
  expect(await fact(s)).toMatchObject({ gross: 600000, net: 600000, ras: 0 });
  expect(await evidence(s)).toMatchObject({ ras_due_bp: null, ras_required: false });
  expect(await admin('SELECT id FROM ledger_entries WHERE company_id=$1', [c.co.companyId])).toEqual([]);
});

it('1c: ledger on, Art. 117 RAS stays required on works; without the turnover a service withholds nothing (1614)', async () => {
  const { c } = await company();
  const works = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  await expect(record(c, 'out', works, 120000)).rejects.toThrow('net_settlement_mismatch');
  const service = await bill(c, 'LISTED_SERVICE');
  // The turnover is asked for only when the person declares a withholding himself (1614).
  await expect(record(c, 'out', service, 500000, { gross_centimes: 600000, certificate_ref: 'RAS-0' })).rejects.toThrow('last_closed_turnover_ht_required');
  expect(await admin('SELECT id FROM payments WHERE company_id=$1', [c.co.companyId])).toEqual([]);
  const s = await record(c, 'out', service, 600000);
  expect(await fact(s)).toMatchObject({ gross: 600000, net: 600000, ras: 0 });
  expect(await admin("SELECT fiscal_evidence->'turnover_unknown' AS unknown, fiscal_evidence->'ras_due_bp' AS due FROM payment_allocations WHERE payment_id=$1", [s]))
    .toEqual([{ unknown: true, due: null }]);
  const p = await record(c, 'out', works, 100000, { gross_centimes: 120000, certificate_ref: 'RAS-1C' });
  expect(await evidence(p)).toMatchObject({ ras_due_bp: 10000, ras_required: true });
  await expectLedgerClean(db, c.as('owner'));
});

it('1b: listed-service history counts only earlier registrations; a backdated registration that lifts a later small one is recorded, the small one gets a note', async () => {
  const { c } = await company();
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,NULL)", [c.p.supplier]);
  // Sept 25: a MAD 48,000 service (not small itself, 100% RAS without ARF).
  const big = await bill(c, 'LISTED_SERVICE', 4800000, 800000);
  await record(c, 'out', big, 4000000, { gross_centimes: 4800000, certificate_ref: 'RAS-25' }, null, randomUUID(), '2026-09-25');
  // Sept 10, entered after: MAD 2,400 alone that day, so small and no RAS (Sept 25 is not in its history).
  const small = await bill(c, 'LISTED_SERVICE', 240000, 40000);
  const s10 = await record(c, 'out', small, 240000, {}, null, randomUUID(), '2026-09-10');
  expect(await fact(s10)).toMatchObject({ ras: 0, net: 240000 });
  // October: a small one frozen at zero RAS on Oct 20, then a MAD 48,000 registration backdated to Oct 5.
  const later = await bill(c, 'LISTED_SERVICE', 240000, 40000, '2026-10-01');
  const o20 = await record(c, 'out', later, 240000, {}, null, randomUUID(), '2026-10-20');
  expect(await fact(o20)).toMatchObject({ ras: 0 });
  const across = await bill(c, 'LISTED_SERVICE', 4800000, 800000, '2026-10-01');
  const frozen = await fact(o20);
  await record(c, 'out', across, 4000000, { gross_centimes: 4800000, certificate_ref: 'RAS-05' }, null, randomUUID(), '2026-10-05');
  expect(await fact(o20)).toEqual(frozen);
  expect(await recheck(c, o20)).toEqual([TYPED]);
  expect(await recheck(c, s10)).toEqual([]);
  await expectLedgerClean(db, c.as('owner'));
});

it('1b: a reserved advance may be allocated and a RAW_AGRI exemption that reopens a frozen monthly allowance leaves a note', async () => {
  const { c, box } = await company();
  const first = await advance(c, box, 1000, '2026-09-02');
  const second = await advance(c, box, 500000, '2026-09-03');
  await advance(c, box, 4499000, '2026-09-01');
  const x = await bill(c, 'GOODS', 120000, 20000);
  const capped = await record(c, 'out', x, 1000, {}, box, randomUUID(), '2026-09-05'); // frozen with both advances counted
  const y = await bill(c, 'GOODS', 120000, 20000);
  await expect(allocateNoted(c, 'out', first, y, 1000)).resolves.toHaveLength(1);
  const z = await bill(c, 'GOODS', 120000, 20000);
  expect(await recheck(c, capped)).toEqual([]);
  await allocateNoted(c, 'out', second, z, 1000, { cash_exception: 'RAW_AGRI', exception_reference: 'PV-7', between_traders: false });
  expect(await recheck(c, capped)).toEqual([TYPED]);
  await expect(advance(c, box, 1000, '2026-09-04')).resolves.toBeTruthy();
  await expectLedgerClean(db, c.as('owner'));
});

it('1b: installments in date order within a month are fine; an earlier month entered after a later one is recorded', async () => {
  const { c } = await company();
  const goods = await bill(c);
  await record(c, 'out', goods, 300000, {}, null, randomUUID(), '2026-09-05');
  await expect(record(c, 'out', goods, 300000, {}, null, randomUUID(), '2026-09-02')).resolves.toBeTruthy();
  // Two MAD 120.03 works installments: the first entered carries the rounding centime (20.01).
  const works = await bill(c, 'EQUIPMENT_WORKS', 24006, 4001);
  const oct = await record(c, 'out', works, 10002, { gross_centimes: 12003, certificate_ref: 'RAS-OCT' }, null, randomUUID(), '2026-10-02');
  expect(await fact(oct)).toMatchObject({ ras: 2001 });
  // The earlier one is the first of the bill in its turn: the same rounding centime, and a note on the other.
  const sep = await record(c, 'out', works, 10002, { gross_centimes: 12003, certificate_ref: 'RAS-SEP' }, null, randomUUID(), '2026-09-20');
  expect(await fact(sep)).toMatchObject({ ras: 2001 });
  expect(await fact(oct)).toMatchObject({ ras: 2001 });
  expect(await recheck(c, oct)).toEqual([TYPED]);
  await expectLedgerClean(db, c.as('owner'));
});

it('1a: the Art. 193 flag of each write is saved once: customer receipt, supplier payment and advance allocation, stable on retry', async () => {
  const { c, box } = await company(false);
  // MAD 1 cash receipt against a MAD 24,000 customer invoice.
  const sale = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(2000000, 'Lot', { vat_rate_bp: 2000 })], date);
  await approveInvoiceText(db, c, sale);
  await postInvoice(db, c.as('owner'), sale);
  const receipt = randomUUID();
  const receive = () =>
    owner<{ id: string }>(c, "SELECT app.record_customer_payment_noted($1,$2,'cash',100,$3::date,'{}',$4,$5::jsonb)::text AS id", [
      receipt, c.p.customer, date, box, JSON.stringify([{ document_id: sale, amount_centimes: 100, fiscal: {} }]),
    ]);
  const [paid] = await receive();
  expect(await evidence(paid!.id)).toMatchObject({ art_193_warning: true });
  expect(await warning(c, receipt)).toBe(true);
  // Released, then the same event again: still the original answer.
  const [alloc] = await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [paid!.id]);
  await owner(c, "SELECT app.release_allocation_once($1,'in',$2)", [randomUUID(), alloc!.id]);
  expect((await receive())[0]!.id).toBe(paid!.id);
  expect(await warning(c, receipt)).toBe(true);
  // Supplier side: an advance (no warning) applied later to a MAD 20,000 bill (warning on the allocation).
  const large = await bill(c, 'GOODS', 2000000, 300000);
  const recorded = randomUUID();
  const recordNoted = () =>
    owner<{ id: string }>(c, "SELECT app.record_supplier_payment_noted($1,$2,'cash',100,$3::date,'{}',$4,'[]')::text AS id", [
      recorded, c.p.supplier, date, box,
    ]);
  const [adv] = await recordNoted();
  expect(await warning(c, recorded)).toBe(false);
  const applied = randomUUID();
  await allocateNoted(c, 'out', adv!.id, large, 100, {}, applied);
  expect(await warning(c, applied)).toBe(true);
  await recordNoted();
  expect(await warning(c, recorded)).toBe(false);
  await allocateNoted(c, 'out', adv!.id, large, 100, {}, applied);
  expect(await warning(c, applied)).toBe(true);
  // Small bill: no warning; another user's event is not readable.
  const small = await bill(c, 'GOODS', 120000, 20000);
  const plain = randomUUID();
  await owner(c, "SELECT app.record_supplier_payment_noted($1,$2,'cash',100,$3::date,'{}',$4,$5::jsonb)", [
    plain, c.p.supplier, date, box, JSON.stringify([{ document_id: small, amount_centimes: 100, fiscal: {} }]),
  ]);
  expect(await warning(c, plain)).toBe(false);
  expect(
    (await db.asUser(c.as('finance'), (q) => q<{ w: boolean }>('SELECT art_193_warning AS w FROM app.payment_write_warning($1)', [receipt])))[0]!.w,
  ).toBe(false);
});

const september = (day: number) => '2026-09-' + String(day).padStart(2, '0');
const individualSupplier = (c: InvoicingCo) =>
  owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,NULL)", [c.p.supplier]);
const withCertificate = (c: InvoicingCo, doc: string, gross: number, net: number, day: number) =>
  record(c, 'out', doc, net, { gross_centimes: gross, certificate_ref: 'RAS-' + day }, null, randomUUID(), september(day));

it('keeps the rate of a MAD 2,400 service when two MAD 24,000 services are typed later with an earlier day', async () => {
  for (const chronological of [false, true]) {
    const { c } = await company(false);
    await individualSupplier(c);
    const small = await bill(c, 'LISTED_SERVICE', 240000, 40000);
    const first = await bill(c, 'LISTED_SERVICE', 2400000, 400000);
    const second = await bill(c, 'LISTED_SERVICE', 2400000, 400000);
    const smallAtZero = () => record(c, 'out', small, 240000, {}, null, randomUUID(), september(20));
    const last = chronological ? undefined : await smallAtZero();
    await withCertificate(c, first, 2400000, 2000000, 5);
    const secondPayment = withCertificate(c, second, 2400000, 2000000, 10);
    if (last) {
      await secondPayment;
      expect(await evidence(last)).toMatchObject({ ras_due_bp: 0, ras: 0 });
      // books off and nothing withheld: the rate alone is no reason to type it again
      expect(await recheck(c, last)).toEqual([]);
    } else {
      await secondPayment;
      const taxed = await withCertificate(c, small, 240000, 200000, 20);
      expect(await evidence(taxed)).toMatchObject({ ras_due_bp: 10000, ras: 40000 });
    }
  }
});

it('moving the first installment of the same MAD 48,000 service earlier counts its registration once', async () => {
  const { c } = await company(false);
  await individualSupplier(c);
  const big = await bill(c, 'LISTED_SERVICE', 4800000, 800000);
  const small = await bill(c, 'LISTED_SERVICE', 120000, 20000);
  const first = await withCertificate(c, big, 120000, 100000, 10);
  const later = await record(c, 'out', small, 120000, {}, null, randomUUID(), september(20));
  const earlier = await withCertificate(c, big, 120000, 100000, 5);
  for (const p of [first, earlier]) expect(await fact(p)).toMatchObject({ gross: 120000, ras: 20000 });
  expect(await evidence(later)).toMatchObject({ ras_due_bp: 0, ras: 0 });
});

const cashPaymentSql = "SELECT app.record_supplier_payment_once($1,$2,'cash',$3,$4::date,'{}',$5,$6::jsonb) AS id";
function cashArgs(c: InvoicingCo, register: string, amount: number, day: number, doc?: string) {
  return [randomUUID(), c.p.supplier, amount, september(day), register,
    JSON.stringify(doc ? [{ document_id: doc, amount_centimes: amount }] : [])];
}
async function cashCapCase() {
  const { c, box } = await company(false);
  const doc = await bill(c);
  await advance(c, box, 4500000, september(1));
  return { c, box, doc };
}
async function checkCashNote(c: InvoicingCo, later: string) {
  expect(await fact(later)).toMatchObject({ recovered: 83333, lost: 0 });
  expect(await recheck(c, later)).toEqual([TYPED]);
  expect(await admin('SELECT id FROM payments WHERE company_id=$1', [c.co.companyId])).toHaveLength(3);
  expect(await admin("SELECT id FROM cash_movements WHERE company_id=$1 AND source_type='payment'", [c.co.companyId])).toHaveLength(3);
  expect(await admin('SELECT id FROM ledger_entries WHERE company_id=$1', [c.co.companyId])).toEqual([]);
}

it('keeps the September 10 cash recovery and notes it when both writes have the same transaction timestamp', async () => {
  const { c, box, doc } = await cashCapCase();
  const later = await db.asUser(c.as('owner'), async q => {
    const [payment] = await q<{ id: string }>(cashPaymentSql, cashArgs(c, box, 500000, 10, doc));
    await q('SET CONSTRAINTS ALL IMMEDIATE');
    await q(cashPaymentSql, cashArgs(c, box, 500000, 5));
    return payment!.id;
  });
  await checkCashNote(c, later);

  const control = await cashCapCase();
  await advance(control.c, control.box, 500000, september(5));
  const after = await record(control.c, 'out', control.doc, 500000, {}, control.box, randomUUID(), september(10));
  expect(await fact(after)).toMatchObject({ recovered: 0, lost: 83333 });
});

it.skipIf(!process.env.TEST_DATABASE_URL)('records a backdated cash advance from a PostgreSQL transaction opened before the frozen payment', async () => {
  const { c, box, doc } = await cashCapCase();
  const earlierTx = await openPg(db.url!);
  try {
    await earlierTx.exec('BEGIN');
    await earlierTx.exec('SET LOCAL ROLE app_user');
    await earlierTx.query("SELECT now(),set_config('app.user_id',$1,true),set_config('app.company_id',$2,true)", [c.as('owner').userId, c.co.companyId]);
    const later = await record(c, 'out', doc, 500000, {}, box, randomUUID(), september(10));
    expect(await earlierTx.query('SELECT now()<created_at AS older FROM payments WHERE id=$1', [later])).toEqual([{ older: true }]);
    await earlierTx.query(cashPaymentSql, cashArgs(c, box, 500000, 5));
    await earlierTx.exec('COMMIT');
    await checkCashNote(c, later);
  } finally {
    await earlierTx.close();
  }
});

it('accepts a backdated MAD 10 cash advance when a later MAD 10 payment stays below both caps', async () => {
  const { c, box } = await company(false);
  const doc = await bill(c, 'GOODS', 120000, 20000);
  const later = await record(c, 'out', doc, 1000, {}, box, randomUUID(), september(5));
  const frozen = await fact(later);
  await advance(c, box, 1000, september(4));
  expect(await fact(later)).toEqual(frozen);
  expect(frozen).toMatchObject({ recovered: 167, lost: 0 });
});

it('assigns the odd VAT centime to the first dated works certificate; typed after, the earlier one takes it too (books on)', async () => {
  for (const chronological of [false, true]) {
    const { c } = await company();
    const doc = await bill(c, 'EQUIPMENT_WORKS', 24006, 4001);
    if (chronological) await withCertificate(c, doc, 12003, 10002, 5);
    const later = await withCertificate(c, doc, 12003, chronological ? 10003 : 10002, 20);
    if (!chronological) {
      await withCertificate(c, doc, 12003, 10002, 5);
      expect(await recheck(c, later)).toEqual([TYPED]);
    }
    expect(await fact(later)).toMatchObject({ ras: chronological ? 2000 : 2001 });
    const certs = await admin(`SELECT fiscal_evidence->>'certificate_ref' AS certificate_ref,
      (fiscal_evidence->>'ras')::int AS amount FROM payment_allocations WHERE company_id=$1 ORDER BY amount DESC,certificate_ref DESC`, [c.co.companyId]);
    expect(certs).toEqual(chronological
      ? [{ certificate_ref: 'RAS-5', amount: 2001 }, { certificate_ref: 'RAS-20', amount: 2000 }]
      : [{ certificate_ref: 'RAS-5', amount: 2001 }, { certificate_ref: 'RAS-20', amount: 2001 }]);
  }
});

it('checks a declared certificate against its own dated net with the ledger off', async () => {
  const { c } = await company(false);
  const doc = await bill(c, 'EQUIPMENT_WORKS', 24006, 4001);
  const later = await withCertificate(c, doc, 12003, 10002, 20);
  const frozen = await fact(later);
  await expect(withCertificate(c, doc, 12003, 10003, 5)).rejects.toThrow('net_settlement_mismatch');
  const earlier = await withCertificate(c, doc, 12003, 10002, 5);
  expect(await fact(earlier)).toMatchObject({ ras: 2001, net: 10002 });
  expect(await fact(later)).toEqual(frozen);
});

it('accepts exact MAD 1,200 goods installments entered October first and September second', async () => {
  const { c } = await company(false);
  const doc = await bill(c, 'GOODS', 240000, 40000);
  const october = await record(c, 'out', doc, 120000, {}, null, randomUUID(), '2026-10-02');
  const frozen = await fact(october);
  const septemberPayment = await record(c, 'out', doc, 120000, {}, null, randomUUID(), september(20));
  expect(await fact(october)).toEqual(frozen);
  for (const p of [october, septemberPayment]) expect(await fact(p)).toMatchObject({ gross: 120000, recovered: 20000, ras: 0 });
});

it('allows a backdated service that leaves the rate unchanged after an independent cheque bounce', async () => {
  const { c } = await company(false);
  await individualSupplier(c);
  const big = await bill(c, 'LISTED_SERVICE', 4800000, 800000);
  const small = await bill(c, 'LISTED_SERVICE', 240000, 40000);
  const [first] = await owner<{ id: string }>(c,
    "SELECT app.record_supplier_payment_once($1,$2,'cheque',4000000,$3,'{\"number\":\"CH-5\"}',NULL,$4) AS id",
    [randomUUID(), c.p.supplier, september(5), JSON.stringify([{ document_id: big, amount_centimes: 4000000,
      fiscal: { gross_centimes: 4800000, certificate_ref: 'RAS-5' } }])]);
  const frozen = await withCertificate(c, small, 240000, 200000, 20);
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'out','bounced',$3)", [randomUUID(), first!.id, september(22)]);
  const extra = await bill(c, 'LISTED_SERVICE', 120000, 20000);
  await record(c, 'out', extra, 120000, {}, null, randomUUID(), september(10));
  expect(await evidence(frozen)).toMatchObject({ ras_due_bp: 10000, ras: 40000 });
});

const allocationProof = (allocation: string) =>
  admin<{ proof: string }>('SELECT fiscal_evidence::text AS proof FROM payment_allocations WHERE id=$1', [allocation]);
const release = (c: InvoicingCo, allocation: string) =>
  owner(c, "SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), allocation]);

it('a locked cash advance cannot add a fiscal adjustment through supplier allocation', async () => {
  const { c, box } = await company();
  const doc = await bill(c);
  const payment = await advance(c, box, 600000, date);
  await lockPeriodForTest(db, c.co.companyId, 2026, 9);
  await expect(allocateNoted(c, 'out', payment, doc, 600000)).rejects.toThrow('period_locked');
  expect(await admin('SELECT id FROM payment_allocations WHERE payment_id=$1', [payment])).toEqual([]);
  expect(await admin("SELECT id FROM ledger_entries WHERE company_id=$1 AND source_type='fiscal_allocation'", [c.co.companyId])).toEqual([]);
});

it.each([false, true])('keeps the VAT of a later payment, with a note, when an exempt advance is released (ledger live %s)', async live => {
  const day = september(3);
  const { c, box } = await company(live);
  const a = await bill(c, 'GOODS', 600000, 100000, day);
  const b = await bill(c, 'GOODS', 600000, 100000, day);
  const d = await bill(c, 'GOODS', 600000, 100000, day);
  const p1 = await advance(c, box, 500000, day);
  const [exempt] = await allocateNoted(c, 'out', p1, a, 500000,
    { cash_exception: 'RAW_AGRI', exception_reference: 'PV-7', between_traders: false });
  const p2 = await record(c, 'out', b, 500000, {}, box, randomUUID(), day);
  expect(await fact(p2)).toMatchObject({ recovered: 83333, lost: 0 });

  // In date order the unexempted advance consumes the allowance before P2.
  const control = await company(live);
  const first = await bill(control.c);
  const second = await bill(control.c);
  await record(control.c, 'out', first, 500000, {}, control.box, randomUUID(), day);
  const after = await record(control.c, 'out', second, 500000, {}, control.box, randomUUID(), day);
  expect(await fact(after)).toMatchObject({ recovered: 0, lost: 83333 });

  await release(c, exempt!.id);
  expect(await recheck(c, p2)).toEqual([UNLINKED]);
  await allocateNoted(c, 'out', p1, d, 500000);
  expect(await fact(p2)).toMatchObject({ recovered: 83333, lost: 0 });
  if (live) await expectLedgerClean(db, c.as('owner'));
});

async function augustService(c: InvoicingCo, method: 'transfer' | 'cheque' | 'lcn') {
  const instrument = { transfer: {}, cheque: { number: 'CH-AOUT' }, lcn: { number: 'LCN-AOUT', due_date: '2026-09-22' } }[method];
  await individualSupplier(c);
  const big = await bill(c, 'LISTED_SERVICE', 4800000, 800000, '2026-08-30');
  const small = await bill(c, 'LISTED_SERVICE', 240000, 40000);
  const [august] = await owner<{ id: string }>(c,
    "SELECT app.record_supplier_payment_once($1,$2,$3,100000,'2026-08-30',$4,NULL,$5) AS id",
    [randomUUID(), c.p.supplier, method, JSON.stringify(instrument),
      JSON.stringify([{ document_id: big, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'RAS-AOUT' } }])]);
  await withCertificate(c, big, 120000, 100000, 5);
  return { august: august!.id, small };
}

const serviceResult = (payment: string) => admin(`SELECT (fiscal_evidence->>'service_basis')::int AS basis,
  (fiscal_evidence->>'ras_due_bp')::int AS rate, (fiscal_evidence->>'ras')::int AS ras
  FROM payment_allocations WHERE payment_id=$1`, [payment]);

it('keeps the RAS of a later payment, with a note, when releasing August registers a MAD 48,000 service in September', async () => {
  const { c } = await company(true, '2026-08-01');
  const { august, small } = await augustService(c, 'transfer');
  const later = await record(c, 'out', small, 240000, {}, null, randomUUID(), september(20));
  const frozen = [{ basis: 240000, rate: 0, ras: 0 }];
  expect(await serviceResult(later)).toEqual(frozen);

  const control = await company(true, '2026-08-01');
  const other = await augustService(control.c, 'transfer');
  await release(control.c, (await fact(other.august)).id);
  const taxed = await withCertificate(control.c, other.small, 240000, 200000, 20);
  expect(await serviceResult(taxed)).toEqual([{ basis: 5040000, rate: 10000, ras: 40000 }]);

  const allocation = (await fact(august)).id;
  await release(c, allocation);
  expect(await serviceResult(later)).toEqual(frozen);
  expect(await recheck(c, later)).toEqual([UNLINKED]);
  await expectLedgerClean(db, c.as('owner'));
});

it.each([
  ['cheque', false], ['cheque', true], ['lcn', false], ['lcn', true],
] as const)('flags only affected settlements after a bounced %s (ledger live %s)', async (method, live) => {
  const { c } = await company(live, '2026-08-01');
  const { august, small } = await augustService(c, method);
  const later = await record(c, 'out', small, 240000, {}, null, randomUUID(), september(20));
  const unaffected = await record(c, 'out', await bill(c), 120000, {}, null, randomUUID(), september(21));
  const allocation = (await fact(later)).id;
  const journal = () => admin(`SELECT to_jsonb(e)::text AS entry,to_jsonb(l)::text AS line FROM ledger_entries e
    JOIN ledger_lines l ON (l.company_id,l.entry_id)=(e.company_id,e.id) WHERE e.source_id=ANY($1::uuid[]) ORDER BY e.id,l.id`,
    [[allocation, later]]);
  expect(await serviceResult(later)).toEqual([{ basis: 240000, rate: 0, ras: 0 }]);
  const frozen = await allocationProof(allocation);
  const posted = await journal();
  if (live) expect(posted.length).toBeGreaterThan(0);
  const status = (state: string, event = randomUUID()) =>
    owner(c, "SELECT app.set_payment_status_once($1,$2,'out',$3,$4)", [event, august, state, september(22)]);
  const event = randomUUID();
  await status('bounced', event);
  await status('bounced', event);
  expect(await admin('SELECT released_on::text FROM payment_allocations WHERE payment_id=$1', [august]))
    .toEqual([{ released_on: september(22) }]);
  expect(await allocationProof(allocation)).toEqual(frozen);
  expect(await journal()).toEqual(posted);
  const thread = (payment: string) => owner<{ body: string }>(c,
    "SELECT body FROM app.record_thread('payment',$1,NULL,NULL,50,'à recalculer')", [payment]);
  const instrument = method === 'cheque' ? 'du chèque CH-AOUT' : "de l'effet LCN-AOUT";
  // Only the rate would change: worth a note once the books are on, when it is asked for.
  expect(await thread(later)).toEqual(live ? [{ body: expect.stringContaining('à recalculer après le rejet ' + instrument) }] : []);
  expect(await thread(unaffected)).toEqual([]);
  const reviews = (day: string) => owner(c, "SELECT code,label,blocking FROM app.ledger_checks($1) WHERE code LIKE 'cgi_recheck_%'", [day]);
  expect(await reviews(september(21))).toEqual([]);
  expect(await reviews(september(22))).toEqual(!live ? [] : [{ code: 'cgi_recheck_' + allocation, label: expect.stringContaining(allocation), blocking: false }]);
  if (live) await expectLedgerClean(db, c.as('owner'));
});

it.each([false, true])('uses the ledger switch for backdated MAD 100.04 goods instalments (ledger live %s)', async live => {
  const { c } = await company(live);
  const doc = await bill(c, 'GOODS', 240000, 40000);
  const october = await record(c, 'out', doc, 10004, {}, null, randomUUID(), '2026-10-02');
  const frozen = await fact(october);
  const earlier = record(c, 'out', doc, 10004, {}, null, randomUUID(), september(20));
  if (live) {
    await earlier;
    expect(await recheck(c, october)).toEqual([TYPED]);
    await expectLedgerClean(db, c.as('owner'));
  } else {
    expect(await fact(await earlier)).toMatchObject({ gross: 10004, recovered: 1667, ras: 0 });
    expect(await admin('SELECT id FROM ledger_entries WHERE company_id=$1', [c.co.companyId])).toEqual([]);
  }
  expect(await fact(october)).toEqual(frozen);
});

it.each([
  ['release', false], ['release', true], ['cancel', false], ['cancel', true],
] as const)('handles one centime on transfer %s (ledger live %s)', async (action, live) => {
  const { c } = await company(live);
  const doc = await bill(c, 'GOODS', 240000, 40000);
  const first = await record(c, 'out', doc, 10004, {}, null, randomUUID(), september(20));
  const later = await record(c, 'out', doc, 10004, {}, null, randomUUID(), '2026-10-02');
  const allocation = (await fact(first)).id;
  const laterFact = await fact(later);
  const frozen = await allocationProof(laterFact.id);
  expect(await fact(first)).toMatchObject({ recovered: 1667 });
  expect(laterFact.recovered).toBe(1668);
  const undo = action === 'release' ? release(c, allocation) :
    owner(c, "SELECT app.set_payment_status_once($1,$2,'out','cancelled','2026-10-03')", [randomUUID(), first]);
  await undo;

  expect(await admin(`SELECT a.released_at IS NOT NULL AS released,p.status FROM payment_allocations a
    JOIN payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id) WHERE a.id=$1`, [allocation]))
    .toEqual([{ released: true, status: action === 'cancel' ? 'cancelled' : 'cleared' }]);
  expect(await allocationProof(laterFact.id)).toEqual(frozen);
  expect(await recheck(c, later)).toEqual(live ? [action === 'cancel' ? CANCELLED : UNLINKED] : []);
  expect(await owner(c, "SELECT code FROM app.ledger_checks() WHERE code LIKE 'cgi_recheck_%'")).toEqual(live ? [{ code: 'cgi_recheck_' + laterFact.id }] : []);
  if (live) await expectLedgerClean(db, c.as('owner'));
});

it.each(['cheque', 'lcn'] as const)('accepts and flags a bounced %s after one centime shifts with the ledger off', async method => {
  const { c } = await company(false);
  const doc = await bill(c, 'GOODS', 240000, 40000);
  const [first] = await owner<{ id: string }>(c,
    "SELECT app.record_supplier_payment_once($1,$2,$3,10004,$4,$5,NULL,$6) AS id",
    [randomUUID(), c.p.supplier, method, september(20), JSON.stringify({ number: 'SEP-20', due_date: '2026-10-03' }),
      JSON.stringify([{ document_id: doc, amount_centimes: 10004 }])]);
  const later = await record(c, 'out', doc, 10004, {}, null, randomUUID(), '2026-10-02');
  const laterFact = await fact(later);
  const frozen = await allocationProof(laterFact.id);
  expect(laterFact.recovered).toBe(1668);
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'out','bounced','2026-10-03')", [randomUUID(), first!.id]);
  expect(await allocationProof(laterFact.id)).toEqual(frozen);
  expect(await owner(c, "SELECT code FROM app.ledger_checks() WHERE code LIKE 'cgi_recheck_%'"))
    .toEqual([{ code: 'cgi_recheck_' + laterFact.id }]);
});

it.each(['manual', 'bounce'] as const)('locks all documents before the union of months on %s release', async kind => {
  const { c } = await company(false);
  const october = await bill(c);
  const septemberDoc = await bill(c);
  const [payment] = await owner<{ id: string }>(c,
    "SELECT app.record_supplier_payment_once($1,$2,'cheque',240000,'2026-08-30',$3,NULL,$4) AS id",
    [randomUUID(), c.p.supplier, '{"number":"CH-LOCK"}', JSON.stringify([october, septemberDoc].map(document_id =>
      ({ document_id, amount_centimes: 120000 })))]);
  await record(c, 'out', october, 120000, {}, null, randomUUID(), '2026-10-02');
  await record(c, 'out', septemberDoc, 120000, {}, null, randomUUID(), september(5));
  const [first] = await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1 AND supplier_invoice_id=$2',
    [payment!.id, october]);

  // Observe acquisition on both engines. xmax identifies the row lock owned by this
  // transaction. Record only the first acquisition of each distinct month.
  await db.asAdmin(async q => {
    const [native] = await q<{ def: string }>("SELECT pg_get_functiondef('app._cgi_partner_lock(uuid,uuid,date)'::regprocedure) AS def");
    await q(native!.def.replace('app._cgi_partner_lock(', 'app._test_native_month_lock('));
    await q(`CREATE OR REPLACE FUNCTION app._cgi_partner_lock(p_company uuid,p_partner uuid,p_day date)
      RETURNS void LANGUAGE plpgsql AS $$
      DECLARE months date[]:=current_setting('test.locked_months')::date[];
        month_start date:=date_trunc('month',p_day)::date;
      BEGIN
        IF EXISTS (SELECT FROM public.supplier_invoices WHERE id=ANY(current_setting('test.expected_docs')::uuid[])
                   AND xmax::text<>pg_current_xact_id()::text) THEN RAISE EXCEPTION 'month before document'; END IF;
        IF NOT month_start=ANY(months) THEN PERFORM set_config('test.locked_months',array_append(months,month_start)::text,true); END IF;
        PERFORM app._test_native_month_lock(p_company,p_partner,p_day);
      END $$`);
    await q("SELECT set_config('app.user_id',$1,true),set_config('app.company_id',$2,true),set_config('test.expected_docs',$3,true),set_config('test.locked_months','{}',true)",
      [c.as('owner').userId, c.co.companyId, '{' + (kind === 'manual' ? [october] : [october, septemberDoc]).join(',') + '}']);
    if (kind === 'manual') {
      await q("SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), first!.id]);
    } else {
      await q("SELECT app.set_payment_status_once($1,$2,'out','bounced','2026-10-03')", [randomUUID(), payment!.id]);
    }
    const months = kind === 'manual' ? '{2026-08-01,2026-10-01}' : '{2026-08-01,2026-09-01,2026-10-01}';
    expect(await q("SELECT current_setting('test.locked_months') AS months")).toEqual([{ months }]);
    await q(native!.def);
    await q('DROP FUNCTION app._test_native_month_lock(uuid,uuid,date)');
  });
});

it('notes a later slot of the same cash advance even when releasing it leaves the total reservation unchanged', async () => {
  const { c, box } = await company(false);
  const p = await advance(c, box, 1000000, september(3));
  const [first] = await allocateNoted(c, 'out', p, await bill(c), 500000);
  const [later] = await allocateNoted(c, 'out', p, await bill(c), 500000);
  await release(c, first!.id);
  expect(await recheck(c, p)).toEqual([UNLINKED]);
  expect(await admin("SELECT (fiscal_evidence->>'lost')::int AS lost FROM payment_allocations WHERE id=$1", [later!.id]))
    .toEqual([{ lost: 83333 }]);
});

it.skipIf(!process.env.TEST_DATABASE_URL)('waits for the document before its cash month and sees the newly committed settlement', async () => {
  const { c, box } = await company(false);
  const a = await bill(c);
  const b = await bill(c);
  const p1 = await advance(c, box, 500000, september(3));
  const [exempt] = await allocateNoted(c, 'out', p1, a, 500000, { cash_exception: 'RAW_AGRI', exception_reference: 'PV-7' });
  const writer = await openPg(db.url!);
  const releaser = await openPg(db.url!);
  try {
    for (const conn of [writer, releaser]) {
      await conn.exec("BEGIN; SET LOCAL lock_timeout='8s'");
      await conn.query("SELECT set_config('app.user_id',$1,true),set_config('app.company_id',$2,true)", [c.as('owner').userId, c.co.companyId]);
    }
    await writer.query('SELECT id FROM supplier_invoices WHERE id=$1 FOR UPDATE', [a]);
    const [w] = await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const [r] = await releaser.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const outcome = releaser.query("SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), exempt!.id])
      .then(() => 'released', (error: Error) => error.message);
    await expect.poll(async () => (await db.db.query<{ blocked: boolean }>(
      'SELECT $1::int=ANY(pg_blocking_pids($2)) AS blocked', [w!.pid,r!.pid]))[0]!.blocked,
      { timeout: 5000, interval: 25 }).toBe(true);
    expect(await writer.query("SELECT pg_try_advisory_xact_lock(hashtextextended('cgi:'||$1::text||':'||$2::text||':2026-09-01',117)) AS free",
      [c.co.companyId, c.p.supplier])).toEqual([{ free: true }]);
    const [p2] = await writer.query<{ id: string }>(cashPaymentSql, cashArgs(c, box, 500000, 3, b));
    await writer.exec('COMMIT');
    expect(await outcome).toBe('released');
    await releaser.exec('COMMIT');
    expect(await recheck(c, p2!.id)).toEqual([UNLINKED]);
    expect(await fact(p2!.id)).toMatchObject({ recovered: 83333, lost: 0 });
  } finally {
    await writer.close();
    await releaser.close();
  }
});

it('assesses both registrations on a bounced cheque together and flags the later service once', async () => {
  const { c } = await company(true, '2026-08-01');
  await individualSupplier(c);
  const big = [
    await bill(c, 'LISTED_SERVICE', 2400000, 400000, '2026-08-30'),
    await bill(c, 'LISTED_SERVICE', 2400000, 400000, '2026-08-30'),
  ];
  const [cheque] = await owner<{ id: string }>(c,
    "SELECT app.record_supplier_payment_once($1,$2,'cheque',240000,'2026-08-30',$3,NULL,$4) AS id",
    [randomUUID(), c.p.supplier, '{"number":"CH-DOUBLE"}', JSON.stringify(big.map(document_id => ({ document_id, amount_centimes: 120000, fiscal: { without_withholding: true } })))]);
  for (const doc of big) await record(c, 'out', doc, 120000, { without_withholding: true }, null, randomUUID(), september(5));
  const small = await bill(c, 'LISTED_SERVICE', 240000, 40000);
  const later = await record(c, 'out', small, 240000, {}, null, randomUUID(), september(20));
  expect(await serviceResult(later)).toEqual([{ basis: 240000, rate: 0, ras: 0 }]);
  await owner(c, "SELECT app.set_payment_status_once($1,$2,'out','bounced',$3)", [randomUUID(), cheque!.id, september(22)]);
  expect(await owner(c, "SELECT code FROM app.ledger_checks() WHERE code LIKE 'cgi_recheck_%'"))
    .toEqual([{ code: 'cgi_recheck_' + (await fact(later)).id }]);
  expect(await admin('SELECT released_on::text FROM payment_allocations WHERE payment_id=$1', [cheque!.id]))
    .toEqual([{ released_on: september(22) }, { released_on: september(22) }]);
});
