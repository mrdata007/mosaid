// 1614: the facts the VAT withholding rule reads (who sells, who buys, what is bought) and the advice shown before a payment.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});
const day = '2026-09-01';
type Row = Record<string, unknown>;
const as = <T extends object = Row>(c: InvoicingCo, role: Parameters<InvoicingCo['as']>[0], sql: string, args: unknown[] = []) =>
  db.asUser(c.as(role), (q) => q<T>(sql, args));
const owner = <T extends object = Row>(c: InvoicingCo, sql: string, args: unknown[] = []) => as<T>(c, 'owner', sql, args);
const admin = <T extends object = Row>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));

async function company(live = false) {
  const c = await seedInvoicing(db, randomUUID());
  await admin('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]);
  if (live) await ledgerOn(db, c.co.companyId, day);
  return c;
}
const person = (c: InvoicingCo) => admin('UPDATE suppliers SET is_company=false WHERE id=$1', [c.p.supplier]);
/** « Personne physique », chosen on his page. */
const individual = (c: InvoicingCo) => owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,NULL)", [c.p.supplier]);
const otherSupplier = async (c: InvoicingCo) =>
  (await owner<{ id: string }>(c, "SELECT app.create_supplier('Autre','placeholder:web','{}') AS id"))[0]!.id;
async function draft(c: InvoicingCo, gross = 600000, vat = 100000, supplier = c.p.supplier, issued = day) {
  const [row] = await owner<{ id: string }>(c, "SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id", [
    randomUUID(),
    JSON.stringify({ supplier_id: supplier, supplier_ref: randomUUID(), invoice_date: issued, total_centimes: gross, vat_centimes: vat }),
    JSON.stringify([{ description: 'Pose', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: vat ? 2000 : 0 }]),
  ]);
  return row!.id;
}
const setNature = (c: InvoicingCo, id: string, operation: string) => owner(c, "SELECT app.set_cgi_operation('out',$1,$2)", [id, operation]);
const confirm = (c: InvoicingCo, id: string) => owner(c, 'SELECT app.confirm_supplier_invoice($1)', [id]);
async function bill(c: InvoicingCo, operation: string, gross = 600000, vat = 100000) {
  const id = await draft(c, gross, vat);
  await setNature(c, id, operation);
  await confirm(c, id);
  return id;
}
const nature = async (id: string) => (await admin<{ n: string }>('SELECT cgi_operation AS n FROM supplier_invoices WHERE id=$1', [id]))[0]!.n;
const pay = async (c: InvoicingCo, doc: string, net: number, fiscal: object = {}, on = day) =>
  (await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'transfer',$3,$4,'{}',NULL,$5::jsonb) AS id", [
    randomUUID(), c.p.supplier, net, on, JSON.stringify([{ document_id: doc, amount_centimes: net, fiscal }]),
  ]))[0]!.id;
const evidence = async (payment: string) =>
  (await admin<{ f: Row }>('SELECT fiscal_evidence AS f FROM payment_allocations WHERE payment_id=$1', [payment]))[0]!.f;
type Advice = { grossCentimes: number; withheldCentimes: number; netCentimes: number; reason: string; certificateValid: boolean; presumed: boolean; required: boolean };
const advice = async (c: InvoicingCo, direction: 'in' | 'out', doc: string, gross: number | null = null, on = day, payment: string | null = null) =>
  (await owner<{ v: Advice | null }>(c, 'SELECT app.withholding_advice($1,$2,$3,NULL,$4,$5) AS v', [direction, doc, on, gross, payment]))[0]!.v;

it('a supplier only recorded as a person: advised, never asked for; a declared withholding is his (100 % of the VAT, 75 % with a certificate)', async () => {
  const c = await company(true);
  const doc = await bill(c, 'LISTED_SERVICE');
  expect(await advice(c, 'out', doc)).toBeNull();
  await person(c);
  expect(await advice(c, 'out', doc)).toEqual({
    grossCentimes: 600000, withheldCentimes: 100000, netCentimes: 500000, reason: 'service_person', certificateValid: false, presumed: true, required: false,
  });
  // Paid whole without a word: recorded as a company's.
  const whole = await evidence(await pay(c, await bill(c, 'LISTED_SERVICE'), 600000));
  expect(whole).toMatchObject({ ras: 0, net: 600000, ras_due_bp: null, turnover_unknown: true });
  expect(whole).not.toHaveProperty('without_withholding');
  // Works are not presumed: the rule does not look at who he is.
  expect(await advice(c, 'out', await bill(c, 'EQUIPMENT_WORKS'))).toMatchObject({ reason: 'works', presumed: false, required: true });
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'PRIVATE_ASSUJETTI',true,NULL,'2026-08-01')", [c.p.supplier]);
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 75000, netCentimes: 525000, certificateValid: true });
  const paid = await evidence(await pay(c, doc, 525000, { gross_centimes: 600000, certificate_ref: 'RAS 1' }));
  expect(paid).toMatchObject({ ras: 75000, net: 525000, ras_due_bp: 7500, turnover_unknown: false, terms: { seller_kind: 'INDIVIDUAL_SUPPLIER' } });
  expect(await admin('SELECT cgi_kind FROM suppliers WHERE id=$1', [c.p.supplier])).toEqual([{ cgi_kind: 'PRIVATE_ASSUJETTI' }]);
  // Chosen on his page: the rule itself.
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'INDIVIDUAL_SUPPLIER',true,NULL,'2026-08-01')", [c.p.supplier]);
  const chosen = await bill(c, 'LISTED_SERVICE');
  expect(await advice(c, 'out', chosen)).toMatchObject({ presumed: false, required: true });
  await expect(pay(c, chosen, 600000)).rejects.toThrow('net_settlement_mismatch');
});

it('a buyer outside VAT withholds nothing: an auto-entrepreneur company, a customer recorded as a person', async () => {
  const c = await company();
  await individual(c);
  const doc = await bill(c, 'LISTED_SERVICE');
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 100000 });
  await owner(c, 'SELECT app.company_set_legal_details($1)', [JSON.stringify({ legal_form: 'Auto-entrepreneur' })]);
  expect(await advice(c, 'out', doc)).toBeNull();
  // A kind chosen on purpose wins over the legal form.
  await owner(c, "SELECT app.set_cgi_party('company',$1,'LARGE_CORP_ASSUJETTI',true,NULL,NULL)", [c.co.companyId]);
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 100000 });
  await owner(c, "SELECT app.set_cgi_party('company',$1,'OTHER',true,NULL,NULL)", [c.co.companyId]);
  expect(await advice(c, 'out', doc)).toBeNull();

  const seller = await company();
  const sale = await createInvoice(db, seller.as('owner'), seller.p.customer, [serviceLine(500000, 'Conseil', { vat_rate_bp: 2000 })], day);
  await owner(seller, "SELECT app.set_cgi_operation('in',$1,'LISTED_SERVICE')", [sale]);
  await approveInvoiceText(db, seller, sale);
  await postInvoice(db, seller.as('owner'), sale);
  await owner(seller, 'SELECT app.company_set_legal_details($1)', [JSON.stringify({ legal_form: 'Entreprise individuelle' })]);
  await admin('UPDATE customers SET is_company=true WHERE id=$1', [seller.p.customer]);
  expect(await advice(seller, 'in', sale)).toMatchObject({ withheldCentimes: 100000 });
  await admin('UPDATE customers SET is_company=false WHERE id=$1', [seller.p.customer]);
  expect(await advice(seller, 'in', sale)).toBeNull();
});

it('the money typed: the part of the bill it settles, above and below what is left to pay', async () => {
  const c = await company(true);
  const ask = async (doc: string, money: number | null, gross: number | null = null, payment: string | null = null) =>
    (await owner<{ v: Advice | null }>(c, "SELECT app.withholding_advice('out',$1,$2,$3,$4,$5) AS v", [doc, day, money, gross, payment]))[0]!.v;
  const doc = await bill(c, 'EQUIPMENT_WORKS');
  const all = { grossCentimes: 600000, withheldCentimes: 100000, netCentimes: 500000 };
  for (const money of [null, 500000, 500001, 600000, 700000]) expect(await ask(doc, money)).toMatchObject(all);
  expect(await ask(doc, 250000)).toMatchObject({ grossCentimes: 300000, withheldCentimes: 50000, netCentimes: 250000 });
  expect(await ask(doc, null, 300000)).toMatchObject({ grossCentimes: 300000, netCentimes: 250000 });
  await expect(ask(doc, 250000, 300000)).rejects.toThrow('invalid_event');
  // An advance of 5 000 on a bill of 12 000 is used whole.
  const larger = await bill(c, 'EQUIPMENT_WORKS', 1200000, 200000);
  const [adv] = await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'transfer',500000,$3,'{}',NULL,'[]') AS id", [randomUUID(), c.p.supplier, day]);
  const a = (await ask(larger, 500000, null, adv!.id))!;
  expect(a).toMatchObject(all);
  await owner(c, "SELECT app.allocate_payment_noted($1,'out',$2,$3,$4,$5::jsonb)", [randomUUID(), adv!.id, larger, a.netCentimes, JSON.stringify({ gross_centimes: a.grossCentimes, certificate_ref: 'RAS 1' })]);
  expect(await owner(c, "SELECT open_centimes::int AS open FROM app.document_open('out',ARRAY[$1::uuid],app.today())", [larger])).toEqual([{ open: 600000 }]);
});

it('the turnover decides between companies; a large company without a turnover withholds', async () => {
  const c = await company();
  const doc = await bill(c, 'LISTED_SERVICE');
  const buyer = (kind: string, turnover: number | null) => owner(c, "SELECT app.set_cgi_party('company',$1,$2,true,$3,NULL)", [c.co.companyId, kind, turnover]);
  await buyer('PRIVATE_ASSUJETTI', 49_999_999_999);
  expect(await advice(c, 'out', doc)).toBeNull();
  await buyer('PRIVATE_ASSUJETTI', 50_000_000_000);
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 100000, reason: 'service_large', required: false });
  await buyer('LARGE_CORP_ASSUJETTI', null);
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 100000, reason: 'service_large' });
  await buyer('PUBLIC_ENTITY', null);
  expect(await advice(c, 'out', doc)).toMatchObject({ withheldCentimes: 75000, reason: 'service_public' });
  // Before 1 July 2026 a private company did not withhold on a company.
  await buyer('LARGE_CORP_ASSUJETTI', null);
  expect(await advice(c, 'out', doc, null, '2026-06-30')).toBeNull();
});

it('the advice is the payment to the centime: installments, an advance, the 5 000 and 50 000 DH limits', async () => {
  const c = await company(true);
  await individual(c);
  const doc = await bill(c, 'LISTED_SERVICE', 600001, 100001);
  let left = 600001;
  for (const gross of [200000, 199999, null]) {
    const a = (await advice(c, 'out', doc, gross))!;
    const f = await evidence(await pay(c, doc, a.netCentimes, { gross_centimes: a.grossCentimes, certificate_ref: 'RAS 2' }));
    expect({ ras: f.ras, net: f.net, gross: f.gross }).toEqual({ ras: a.withheldCentimes, net: a.netCentimes, gross: a.grossCentimes });
    left -= a.grossCentimes;
  }
  expect(left).toBe(0);
  expect(await advice(c, 'out', doc)).toBeNull();
  // Small services: nothing, until the month passes 50 000 DH with this supplier (6 000.01 DH paid above).
  expect(await advice(c, 'out', await bill(c, 'LISTED_SERVICE', 500000, 83333))).toBeNull();
  const big = await bill(c, 'LISTED_SERVICE', 4300000, 716667);
  const a = (await advice(c, 'out', big))!;
  await pay(c, big, a.netCentimes, { gross_centimes: a.grossCentimes, certificate_ref: 'RAS 3' });
  const small = await bill(c, 'LISTED_SERVICE', 120000, 20000);
  expect(await advice(c, 'out', small)).toMatchObject({ withheldCentimes: 20000 });
  expect(await advice(c, 'out', small, null, '2026-10-01')).toBeNull();
  // An advance already paid: its own day counts, not the day asked.
  const [adv] = await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'transfer',200000,$3,'{}',NULL,'[]') AS id", [randomUUID(), c.p.supplier, day]);
  expect(await advice(c, 'out', small, null, '2026-10-01', adv!.id)).toMatchObject({ withheldCentimes: 20000, netCentimes: 100000 });
});

it('is silent on goods, on a bill without VAT, above what is owed and on works with a certificate', async () => {
  const c = await company();
  await individual(c);
  expect(await advice(c, 'out', await bill(c, 'GOODS'))).toBeNull();
  expect(await advice(c, 'out', await bill(c, 'LISTED_SERVICE', 600000, 0))).toBeNull();
  const works = await bill(c, 'EQUIPMENT_WORKS', 120000, 20000);
  expect(await advice(c, 'out', works, 120001)).toBeNull();
  expect(await advice(c, 'out', works)).toMatchObject({ withheldCentimes: 20000, reason: 'works', required: false });
  await owner(c, "SELECT app.set_cgi_party('supplier',$1,'PRIVATE_ASSUJETTI',true,NULL,'2026-08-01')", [c.p.supplier]);
  expect(await advice(c, 'out', works)).toBeNull();
});

it('a customer who withholds: a public body on services, and a sole trader as seller', async () => {
  const c = await company();
  const sale = async () => {
    const id = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(500000, 'Conseil', { vat_rate_bp: 2000 })], day);
    await owner(c, "SELECT app.set_cgi_operation('in',$1,'LISTED_SERVICE')", [id]);
    await approveInvoiceText(db, c, id);
    await postInvoice(db, c.as('owner'), id);
    return id;
  };
  const doc = await sale();
  expect(await advice(c, 'in', doc)).toBeNull();
  await owner(c, "SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [c.p.customer]);
  expect(await advice(c, 'in', doc)).toMatchObject({ withheldCentimes: 75000, netCentimes: 525000, reason: 'service_public' });
  await owner(c, "SELECT app.set_cgi_party('customer',$1,'PRIVATE_ASSUJETTI',true,NULL,NULL)", [c.p.customer]);
  await owner(c, 'SELECT app.company_set_legal_details($1)', [JSON.stringify({ legal_form: 'Entreprise individuelle' })]);
  expect(await advice(c, 'in', doc)).toMatchObject({ withheldCentimes: 100000, reason: 'service_person' });
});

it('asks for the right of the direction and never answers for another company', async () => {
  const c = await company();
  await individual(c);
  const doc = await bill(c, 'LISTED_SERVICE');
  await expect(as(c, 'checker', "SELECT app.withholding_advice('out',$1,$2,NULL,NULL,NULL)", [doc, day])).rejects.toThrow('forbidden_role');
  expect(await advice(await company(), 'out', doc)).toBeNull();
});

it('proposes the nature of the last confirmed bill of the same supplier, on a new draft and when the supplier changes', async () => {
  const c = await company();
  expect(await nature(await draft(c))).toBe('GOODS');
  await bill(c, 'LISTED_SERVICE');
  const next = await draft(c);
  expect(await nature(next)).toBe('LISTED_SERVICE');
  const other = await otherSupplier(c);
  const update = (id: string, header: object, operation: string | null = null) =>
    owner(c, 'SELECT app.save_bill_draft(NULL,$1,$2::jsonb,NULL,NULL,NULL,$3)', [id, JSON.stringify(header), operation]);
  await update(next, { supplier_id: other });
  expect(await nature(next)).toBe('GOODS');
  await update(next, { supplier_id: c.p.supplier });
  expect(await nature(next)).toBe('LISTED_SERVICE');
  // Chosen by the person: kept while the supplier stays, and stronger than the proposal in the same save.
  await update(next, { supplier_id: c.p.supplier }, 'EQUIPMENT_WORKS');
  await update(next, { supplier_id: c.p.supplier, supplier_ref: 'X-1' });
  expect(await nature(next)).toBe('EQUIPMENT_WORKS');
  await update(next, { supplier_id: other }, 'LISTED_SERVICE');
  expect(await nature(next)).toBe('LISTED_SERVICE');
});

it('creates the bill and its nature together: all or nothing, the same request twice makes one bill', async () => {
  const c = await company();
  const create = (role: Parameters<InvoicingCo['as']>[0], event: string, operation: string | null) =>
    as<{ id: string }>(c, role, "SELECT app.propose_supplier_bill_with_source_once($1,NULL,'invoice',$2::jsonb,'[]',NULL,NULL,$3) AS id", [
      event, JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-9' }), operation,
    ]);
  const event = randomUUID();
  const [first] = await create('owner', event, 'LISTED_SERVICE');
  expect(await nature(first!.id)).toBe('LISTED_SERVICE');
  expect(await create('owner', event, 'LISTED_SERVICE')).toEqual([first]);
  await expect(create('owner', event, 'GOODS')).rejects.toThrow('invalid_event');
  // May draft, may not choose the nature: nothing is written.
  const count = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id=$1', [c.co.companyId]))[0]!.n;
  const before = await count();
  await expect(create('magasin', randomUUID(), 'LISTED_SERVICE')).rejects.toThrow('forbidden_role');
  expect(await count()).toBe(before);
  await create('magasin', randomUUID(), null);
  expect(await count()).toBe(before + 1);
});

it('corrects the nature of a confirmed bill only while nothing recorded relies on it', async () => {
  const c = await company();
  await individual(c);
  const doc = await bill(c, 'GOODS');
  await setNature(c, doc, 'LISTED_SERVICE');
  expect(await nature(doc)).toBe('LISTED_SERVICE');
  // Everything else stays locked.
  await expect(admin('UPDATE supplier_invoices SET total_centimes=1 WHERE id=$1', [doc])).rejects.toThrow('immutable_row');
  const payment = await pay(c, doc, 100000);
  await expect(setNature(c, doc, 'GOODS')).rejects.toThrow('document_linked');
  const [a] = await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id=$1', [payment]);
  await owner(c, "SELECT app.release_allocation_once($1,'out',$2)", [randomUUID(), a!.id]);
  await setNature(c, doc, 'GOODS');
  const credit = async () => {
    const [n] = await owner<{ id: string }>(c, "SELECT app.propose_supplier_invoice($1,'scan/n.jpg',NULL,$2::jsonb,$3::jsonb,'credit_note') AS id", [
      randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'AV-1', invoice_date: day, total_centimes: 12000, vat_centimes: 2000, corrects_id: doc }),
      JSON.stringify([{ description: 'Pose', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }]),
    ]);
    await confirm(c, n!.id);
  };
  await credit();
  await expect(setNature(c, doc, 'LISTED_SERVICE')).rejects.toThrow('document_linked');
  await expect(as(c, 'magasin', "SELECT app.set_cgi_operation('out',$1,'GOODS')", [doc])).rejects.toThrow('forbidden_role');
});

it('tells the supplier page what applies, from his bills of the last 12 months', async () => {
  const c = await company();
  await person(c);
  const read = async (on = day) => (await owner<{ v: object }>(c, 'SELECT app.supplier_withholding($1,$2) AS v', [c.p.supplier, on]))[0]!.v;
  await bill(c, 'GOODS');
  expect(await read()).toEqual({ worksBp: 0, servicesBp: 0, servicesPresumed: false });
  await bill(c, 'LISTED_SERVICE');
  const works = await draft(c);
  await setNature(c, works, 'EQUIPMENT_WORKS');
  expect(await read()).toEqual({ worksBp: 10000, servicesBp: 10000, servicesPresumed: true });
  await owner(c, 'SELECT app.reject_supplier_invoice($1)', [works]);
  expect(await read()).toEqual({ worksBp: 0, servicesBp: 10000, servicesPresumed: true });
  expect(await read('2027-09-02')).toEqual({ worksBp: 0, servicesBp: 0, servicesPresumed: false });
  await individual(c);
  expect(await read()).toEqual({ worksBp: 0, servicesBp: 10000, servicesPresumed: false });
});

it('gives the company page what fiscal.set_company writes', async () => {
  const c = await company();
  const read = async () => (await owner<{ v: object }>(c, 'SELECT app.company_fiscal_get() AS v'))[0]!.v;
  expect(await read()).toEqual({ kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null, arfIssuedOn: null, arfWasRecorded: false });
  await owner(c, "SELECT app.set_cgi_party('company',$1,'INSURER',false,123,'2026-08-01')", [c.co.companyId]);
  expect(await read()).toEqual({ kind: 'INSURER', publicProcurement: false, turnoverCentimes: 123, arfIssuedOn: '2026-08-01', arfWasRecorded: true });
  // The turnover: for who may edit the company only.
  for (const role of ['finance', 'ventes', 'achats', 'magasin'] as const) {
    await expect(as(c, role, 'SELECT app.company_fiscal_get()')).rejects.toThrow('forbidden_role');
  }
});

it('books on: a supplier can be paid whole when the person says so; what was due stays in the evidence', async () => {
  const c = await company(true);
  await individual(c);
  const doc = await bill(c, 'LISTED_SERVICE');
  await expect(pay(c, doc, 600000)).rejects.toThrow('net_settlement_mismatch');
  // Only whole, only true.
  await expect(pay(c, doc, 500000, { gross_centimes: 600000, certificate_ref: 'RAS 1', without_withholding: true })).rejects.toThrow('invalid_event');
  await expect(pay(c, doc, 600000, { without_withholding: false })).rejects.toThrow('invalid_event');
  const paid = await evidence(await pay(c, doc, 200000, { without_withholding: true }));
  expect(paid).toMatchObject({ ras: 0, net: 200000, gross: 200000, ras_due_bp: 10000, ras_required: false, without_withholding: true });
  // The rest can still be withheld on, and an advance applied whole.
  const a = (await advice(c, 'out', doc, 200000))!;
  const withheld = await evidence(await pay(c, doc, a.netCentimes, { gross_centimes: 200000, certificate_ref: 'RAS 1' }));
  expect(withheld).toMatchObject({ ras: a.withheldCentimes, ras_required: true });
  expect(withheld).not.toHaveProperty('without_withholding');
  const [adv] = await owner<{ id: string }>(c, "SELECT app.record_supplier_payment_once($1,$2,'transfer',200000,$3,'{}',NULL,'[]') AS id", [randomUUID(), c.p.supplier, day]);
  const allocate = (fiscal: object) => owner(c, "SELECT app.allocate_payment_noted($1,'out',$2,$3,200000,$4::jsonb)", [randomUUID(), adv!.id, doc, JSON.stringify(fiscal)]);
  await expect(allocate({})).rejects.toThrow('net_settlement_mismatch');
  await allocate({ without_withholding: true });
  expect(await owner(c, "SELECT open_centimes::int AS open FROM app.document_open('out',ARRAY[$1::uuid],app.today())", [doc])).toEqual([{ open: 0 }]);
  await expectLedgerClean(db, c.as('owner'));
});

it('books on: a received cheque handed to a supplier, without a bill, is then applied to it with the withholding', async () => {
  const c = await company(true);
  const doc = await bill(c, 'EQUIPMENT_WORKS');
  const [cheque] = await owner<{ id: string }>(c, "SELECT app.record_customer_payment_once($1,$2,'cheque',500000,$3,$4,NULL,'[]') AS id", [
    randomUUID(), c.p.customer, day, JSON.stringify({ number: '0000042' })]);
  const endorse = (allocations: object[]) => owner<{ id: string }>(c, 'SELECT app.instrument_endorse_once($1,$2,$3,$4,$5::jsonb,NULL) AS id', [
    randomUUID(), cheque!.id, c.p.supplier, day, JSON.stringify(allocations)]);
  await expect(endorse([{ document_id: doc, amount_centimes: 500000 }])).rejects.toThrow('net_settlement_mismatch');
  const [out] = await endorse([]);
  const a = (await advice(c, 'out', doc, null, day, out!.id))!;
  expect(a).toMatchObject({ netCentimes: 500000, withheldCentimes: 100000 });
  await owner(c, "SELECT app.allocate_payment_noted($1,'out',$2,$3,500000,$4::jsonb)", [randomUUID(), out!.id, doc, JSON.stringify({ gross_centimes: 600000, certificate_ref: 'RAS 4' })]);
  expect(await evidence(out!.id)).toMatchObject({ gross: 600000, ras: 100000 });
  await expectLedgerClean(db, c.as('owner'));
});

it('books on: a customer who withheld nothing is recorded as he paid; his choice cannot carry our key', async () => {
  const c = await company(true);
  await owner(c, "SELECT app.set_cgi_party('customer',$1,'PUBLIC_ENTITY',true,NULL,NULL)", [c.p.customer]);
  const id = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(500000, 'Conseil', { vat_rate_bp: 2000 })], day);
  await owner(c, "SELECT app.set_cgi_operation('in',$1,'LISTED_SERVICE')", [id]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  expect(await advice(c, 'in', id)).toMatchObject({ withheldCentimes: 75000, required: false });
  const receive = async (amount: number, fiscal: object) => (await owner<{ id: string }>(c, "SELECT app.record_customer_payment_once($1,$2,'transfer',$3,$4,'{}',NULL,$5::jsonb) AS id", [
    randomUUID(), c.p.customer, amount, day, JSON.stringify([{ document_id: id, amount_centimes: amount, fiscal }])]))[0]!.id;
  await expect(receive(300000, { without_withholding: true })).rejects.toThrow('invalid_event');
  expect(await evidence(await receive(300000, {}))).toMatchObject({ ras: 0, net: 300000, ras_due_bp: 7500, ras_required: false });
  // What he did withhold is still checked.
  await expect(receive(290000, { gross_centimes: 300000, certificate_ref: 'A 1' })).rejects.toThrow('net_settlement_mismatch');
  expect(await evidence(await receive(262500, { gross_centimes: 300000, certificate_ref: 'A 1' }))).toMatchObject({ ras: 37500, ras_required: true });
  await expectLedgerClean(db, c.as('owner'));
});

it('a bill the Checker approved is corrected with his right only, while unpaid', async () => {
  const c = await company();
  await individual(c);
  // typed without a file
  const [typed] = await owner<{ id: string }>(c, "SELECT app.propose_supplier_bill_with_source_once($1,NULL,'invoice',$2::jsonb,$3::jsonb,NULL,NULL) AS id", [
    randomUUID(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'SP-1', invoice_date: day, total_centimes: 600000, vat_centimes: 100000 }),
    JSON.stringify([{ description: 'Pose', line_total_centimes: 600000, vat_centimes: 100000, vat_rate_bp: 2000 }]),
  ]);
  const id = typed!.id;
  const [check] = await as<{ id: string }>(c, 'achats', 'SELECT app.request_supplier_invoice_check($1) AS id', [id]);
  await as(c, 'checker', 'SELECT app.decide_text_check($1,true)', [check!.id]);
  await confirm(c, id);
  const change = (role: Parameters<InvoicingCo['as']>[0], operation: string) => as(c, role, "SELECT app.set_cgi_operation('out',$1,$2)", [id, operation]);
  await expect(change('achats', 'LISTED_SERVICE')).rejects.toThrow('forbidden_role');
  await expect(change('checker', 'LISTED_SERVICE')).rejects.toThrow('forbidden_role');
  await change('owner', 'LISTED_SERVICE');
  expect(await nature(id)).toBe('LISTED_SERVICE');
  await pay(c, id, 100000);
  await expect(change('owner', 'GOODS')).rejects.toThrow('document_linked');
});
