// Money writes (REVIEW STOP): replay with the same clientEventId writes nothing twice, a reused id of
// another kind is refused, step-up expiry, roles, another company's documents.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let inv = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean | null }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: c.fresh === null ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh: boolean | null = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: { id: string }; code?: string } };
}
const count = async (sql: string, p: unknown[]) => (await t.asAdmin((q) => q<{ n: number }>(sql, p)))[0]!.n;

async function postedInvoice(c: InvoicingCo, price: number): Promise<string> {
  const ventes = tok(c, 'ventes');
  const id = (await op('invoices.create', ventes, { clientEventId: randomUUID(), customerId: c.p.customer, lines: [{ description: 'Pose', qty: 2, unitPriceCentimes: price, vatRateBp: 2000 }] })).body.data!.id;
  const check = (await op('invoices.request_check', ventes, { invoiceId: id })).body.data as unknown as { checkId: string };
  await op('checks.decide', tok(c, 'checker'), { checkId: check.checkId, approve: true });
  expect((await op('invoices.post', ventes, { invoiceId: id })).status).toBe(200);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  today = await dbTodayAwayFromMidnight(t);
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  inv = await postedInvoice(L, 50000); // TTC 120000
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

let today = ''; // the database's day (set in beforeAll), not the machine clock's
const pay = (ev: string, amount = 60000, alloc = inv) => ({
  clientEventId: ev,
  customerId: L.p.customer,
  method: 'transfer',
  amountCentimes: amount,
  paidOn: today,
  allocations: [{ documentId: alloc, amountCentimes: amount }],
});

describe('money writes', () => {
  it('cheque (number), LCN (number + due date) and cash (register; a supplier cash payment above the balance -> insufficient_cash)', async () => {
    const base = { customerId: L.p.customer, amountCentimes: 100, paidOn: today };
    const fin = tok(L, 'finance');
    expect(await op('payments.record', fin, { ...base, clientEventId: randomUUID(), method: 'cheque' })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    const ch = await op('payments.record', fin, { ...base, clientEventId: randomUUID(), method: 'cheque', instrument: { instrumentNumber: 'CHQ-1', bankName: 'Banque Test' } });
    expect(ch.status).toBe(200);
    const got = (await op('payments.get', fin, { paymentId: ch.body.data!.id })).body.data as unknown as { instrumentNumber: string; bankName: string };
    expect(got).toMatchObject({ instrumentNumber: 'CHQ-1', bankName: 'Banque Test' });
    expect(await op('payments.record', fin, { ...base, clientEventId: randomUUID(), method: 'lcn', instrument: { instrumentNumber: 'LCN-1' } })).toMatchObject({ status: 400 });
    const lcn = await op('payments.record', fin, { ...base, clientEventId: randomUUID(), method: 'lcn', instrument: { instrumentNumber: 'LCN-1', dueDate: '2099-01-31' } });
    expect(lcn.status).toBe(200);
    const reg = (await t.asUser(L.as('owner'), (q) => q<{ v: string }>(`SELECT app.create_cash_register('Caisse') ::text AS v`)))[0]!.v;
    expect((await op('payments.record', fin, { ...base, clientEventId: randomUUID(), method: 'cash', amountCentimes: 5000, cashRegisterId: reg })).status).toBe(200);
    const out = await op('supplier_payments.record', fin, {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'cash', amountCentimes: 9000, paidOn: today, cashRegisterId: reg,
    });
    expect(out).toMatchObject({ status: 409, body: { code: 'insufficient_cash' } });
    expect(await op('payments.record', fin, { ...base, clientEventId: randomUUID(), amountCentimes: 1_000_000_000_001, method: 'transfer' })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
  });

  it('payments.record: allocated to the invoice; identical replay -> same id; replay with other content -> invalid_event; one payment', async () => {
    const ev = randomUUID();
    const a = await op('payments.record', tok(L, 'finance'), pay(ev));
    expect(a.status).toBe(200);
    const same = await op('payments.record', tok(L, 'finance'), pay(ev));
    expect(same.body.data!.id).toBe(a.body.data!.id);
    expect(await op('payments.record', tok(L, 'finance'), pay(ev, 1000))).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE company_id = $1 AND amount_centimes = 60000', [L.co.companyId])).toBe(1);
    const p = (await op('payments.get', tok(L, 'finance'), { paymentId: a.body.data!.id })).body.data as unknown as { amountCentimes: number; allocatedCentimes: number };
    expect(p).toMatchObject({ amountCentimes: 60000, allocatedCentimes: 60000 });
    // The same event id for another kind of write -> invalid_event, nothing written.
    const s = await op('supplier_payments.record', tok(L, 'finance'), { ...pay(ev), customerId: undefined, supplierId: L.p.supplier, allocations: [] });
    expect(s).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
  });

  it('PIN reduction 2026-12-04: a stale PIN is never asked again on the four (the op runs: an unknown record -> 404, nothing written); roles without the code -> 403', async () => {
    const before = await count('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [L.co.companyId]);
    // each with a role that holds its right, the PIN checked 6 minutes ago
    for (const [name, role, body] of [
      ['payments.record', 'finance', { ...pay(randomUUID(), 100), customerId: randomUUID(), allocations: [] }],
      ['supplier_payments.record', 'finance', { ...pay(randomUUID(), 100), customerId: undefined, supplierId: randomUUID(), allocations: [] }],
      ['credit_notes.create', 'ventes', { clientEventId: randomUUID(), invoiceId: randomUUID(), lines: [{ invoiceLineId: randomUUID(), qty: 1 }] }],
      ['bills.confirm', 'achats', { clientEventId: randomUUID(), billId: randomUUID() }],
    ] as const) {
      expect(await op(name, tok(L, role, false), body), name).toMatchObject({ status: 404, body: { code: 'not_found' } });
    }
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [L.co.companyId])).toBe(before);
    expect(await op('payments.record', tok(L, 'worker'), pay(randomUUID(), 100))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('payments.record', tok(L, 'achats'), pay(randomUUID(), 100))).toMatchObject({ status: 403 });
    expect(await op('bills.confirm', tok(L, 'ventes'), { clientEventId: randomUUID(), billId: randomUUID() })).toMatchObject({ status: 403 });
  });

  it("company B cannot allocate to L's invoice, credit it or confirm L's bill; nothing is written", async () => {
    const before = await count('SELECT count(*)::int AS n FROM payments', []);
    const r = await op('payments.record', tok(B, 'finance'), { ...pay(randomUUID(), 100), customerId: B.p.customer });
    expect([400, 403, 404, 409]).toContain(r.status);
    expect(await count('SELECT count(*)::int AS n FROM payments', [])).toBe(before);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    expect((await op('credit_notes.create', tok(B, 'owner'), { clientEventId: randomUUID(), invoiceId: inv, lines: [{ invoiceLineId: line, qty: 1 }] })).status).toBe(404);
    const bill = await t.asUser(L.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'F-1', invoice_date: '2026-01-15', total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Service', line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    );
    expect((await op('bills.confirm', tok(B, 'owner'), { clientEventId: randomUUID(), billId: bill[0]!.v })).status).toBe(404);
    // L confirms it; replay -> same id, no error; another bill with the same event id -> invalid_event.
    const ev = randomUUID();
    expect((await op('bills.confirm', tok(L, 'owner'), { clientEventId: ev, billId: bill[0]!.v })).status).toBe(200);
    expect((await op('bills.confirm', tok(L, 'owner'), { clientEventId: ev, billId: bill[0]!.v })).body.data!.id).toBe(bill[0]!.v);
    expect(await op('bills.confirm', tok(L, 'owner'), { clientEventId: ev, billId: randomUUID() })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect((await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM supplier_invoices WHERE id = $1', [bill[0]!.v])))[0]!.s).toBe('confirmed');
  });

  it('credit_notes.create: a draft credit note on the posted invoice; replay -> same id, one credit note', async () => {
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const ev = randomUUID();
    const body = { clientEventId: ev, invoiceId: inv, lines: [{ invoiceLineId: line, qty: 1 }] };
    const a = await op('credit_notes.create', tok(L, 'ventes'), body);
    expect(a.status).toBe(200);
    expect((await op('credit_notes.create', tok(L, 'ventes'), body)).body.data!.id).toBe(a.body.data!.id);
    expect(await count(`SELECT count(*)::int AS n FROM invoices WHERE kind = 'credit_note' AND company_id = $1`, [L.co.companyId])).toBe(1);
    const cn = (await op('invoices.get', tok(L, 'ventes'), { invoiceId: a.body.data!.id })).body.data as unknown as { kind: string; status: string; htCentimes: number };
    expect(cn).toMatchObject({ kind: 'credit_note', status: 'draft', htCentimes: 50000 });
  });
});

it('classifies draft documents without a PIN and keeps role, Checker and party step-up rules', async () => {
  const c = await seedInvoicing(t, 'Classification CGI test');
  const sales = tok(c, 'ventes', null);
  const purchases = tok(c, 'achats', null);
  const checker = tok(c, 'checker');
  const line = { description: 'Travaux fictifs', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 };
  const sale = await op('invoices.create', sales, { clientEventId: randomUUID(), customerId: c.p.customer, lines: [line] });
  expect(sale.status).toBe(200);
  const invoiceId = sale.body.data!.id;
  const bill = await op('bills.propose', purchases, { clientEventId: randomUUID(),
    header: { supplierId: c.p.supplier, supplierRef: 'CGI-TEST-1', invoiceDate: '2026-01-15', totalCentimes: 120000, vatCentimes: 20000 },
    lines: [{ description: line.description, qty: line.qty, vatRateBp: line.vatRateBp, lineTotalCentimes: 120000, vatCentimes: 20000 }],
  });
  expect(bill.status).toBe(200);
  const billId = bill.body.data!.id;
  const approve = async (name: string, caller: string, input: object) => {
    const check = await op(name, caller, input);
    expect(check.status).toBe(200);
    const { checkId } = check.body.data as unknown as { checkId: string };
    expect((await op('checks.decide', checker, { checkId, approve: true })).status).toBe(200);
  };
  await approve('invoices.request_check', sales, { invoiceId });
  await approve('bills.request_check', purchases, { billId });
  for (const [name, allowed, refused, id] of [
    ['fiscal.set_sale_operation', sales, purchases, invoiceId],
    ['fiscal.set_purchase_operation', purchases, sales, billId],
  ] as const) {
    const input = { id, operation: 'EQUIPMENT_WORKS' };
    expect(await op(name, refused, input)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op(name, allowed, input)).toMatchObject({ status: 200, body: { data: { ok: true } } });
  }
  const post = () => op('invoices.post', tok(c, 'ventes'), { invoiceId });
  const confirm = () => op('bills.confirm', tok(c, 'achats'), { clientEventId: randomUUID(), billId });
  expect(await post()).toMatchObject({ status: 409, body: { code: 'check_required' } });
  expect(await confirm()).toMatchObject({ status: 409, body: { code: 'check_required' } });
  await approve('invoices.request_check', sales, { invoiceId });
  await approve('bills.request_check', purchases, { billId });
  expect((await post()).status).toBe(200);
  expect((await confirm()).status).toBe(200);
  const buyer = { kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null };
  for (const [name, token, input] of [
    ['fiscal.set_company', tok(c, 'owner', null), { id: c.co.companyId, ...buyer, arfIssuedOn: null }],
    ['fiscal.set_customer', sales, { id: c.p.customer, ...buyer }],
    ['fiscal.set_supplier', purchases, { id: c.p.supplier, kind: buyer.kind, arfIssuedOn: null }],
  ] as const) {
    expect(await op(name, token, input)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
  }
});

it('passes explicit certificate corrections through the partner and fiscal operations', async () => {
  const c = await seedInvoicing(t, 'Correction ARF API test');
  const owner = tok(c, 'owner');
  const company = { id: c.co.companyId, kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null };
  const supplier = { id: c.p.supplier, kind: 'PRIVATE_ASSUJETTI' };
  expect((await op('fiscal.set_supplier', owner, { ...supplier, arfIssuedOn: '2026-06-01' })).status).toBe(200);
  expect((await op('suppliers.update', owner, { supplierId: c.p.supplier,
    fields: { taxCertificateDate: '2026-06-02', taxCertificateChange: 'correction' } })).status).toBe(200);
  expect(await op('fiscal.set_supplier', owner, { ...supplier, arfIssuedOn: null }))
    .toMatchObject({ status: 400, body: { code: 'arf_change_reason_required' } });
  expect((await op('fiscal.set_supplier', owner, { ...supplier, arfIssuedOn: '2026-06-03', arfChange: 'correction' })).status).toBe(200);
  expect((await op('fiscal.set_company', owner, { ...company, arfIssuedOn: '2026-06-01' })).status).toBe(200);
  expect(await op('fiscal.set_company', owner, { ...company, arfIssuedOn: '2026-06-02' }))
    .toMatchObject({ status: 400, body: { code: 'arf_change_reason_required' } });
  expect((await op('fiscal.set_company', owner, { ...company, arfIssuedOn: '2026-06-02', arfChange: 'correction' })).status).toBe(200);
  expect(await t.asAdmin((q) => q(
    `SELECT supplier_id AS supplier,issued_on::text AS issued,retracted FROM app.cgi_arf_history
      WHERE company_id=$1 ORDER BY supplier_id NULLS FIRST,issued_on`, [c.co.companyId],
  ))).toEqual([
    { supplier: null, issued: '2026-06-01', retracted: true },
    { supplier: c.p.supplier, issued: '2026-06-01', retracted: true },
    { supplier: c.p.supplier, issued: '2026-06-02', retracted: true },
  ]);
});

it('settles Art. 117 through Fastify with the ledger off and replays a cleared payment once', async () => {
  const sales = tok(B, 'ventes');
  const id = (await op('invoices.create', sales, { clientEventId: randomUUID(), customerId: B.p.customer,
    lines: [{ description: 'Travaux', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }] })).body.data!.id;
  expect((await op('fiscal.set_sale_operation', tok(L, 'owner'), { id, operation: 'EQUIPMENT_WORKS' })).status).toBe(404);
  expect((await op('fiscal.set_sale_operation', sales, { id, operation: 'EQUIPMENT_WORKS' })).status).toBe(200);
  const check = (await op('invoices.request_check', sales, { invoiceId: id })).body.data as unknown as { checkId: string };
  await op('checks.decide', tok(B, 'checker'), { checkId: check.checkId, approve: true });
  expect((await op('invoices.post', sales, { invoiceId: id })).status).toBe(200);
  const paidOn = (await t.asAdmin(q => q<{ day: string }>('SELECT app.today()::text AS day')))[0]!.day;
  const body = { clientEventId: randomUUID(), customerId: B.p.customer, paidOn, method: 'transfer', amountCentimes: 100000,
    allocations: [{ documentId: id, amountCentimes: 100000, fiscal: { grossCentimes: 120000, certificateRef: 'PV-RAS-2026' } }] };
  const fin = tok(B, 'finance');
  const response = await op('payments.record', fin, body);
  expect(response.status).toBe(200);
  expect(await op('payments.record', fin, body)).toEqual(response);
  expect(await t.asAdmin(q => q('SELECT certificate_ref,amount_centimes::int AS ras FROM ledger_vat_withholdings WHERE invoice_id=$1',[id])))
    .toEqual([{ certificate_ref: 'PV-RAS-2026', ras: 20000 }]);
});

async function confirmedSupplierBill(c: InvoicingCo, gross: number, paidOn: string) {
  const owner = (sql: string, args: unknown[]) => t.asUser(c.as('owner'), q => q<{ id: string }>(sql, args));
  const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: paidOn, total_centimes: gross, vat_centimes: gross / 6 };
  const lines = [{ description: 'Fourniture', line_total_centimes: gross, vat_centimes: gross / 6, vat_rate_bp: 2000 }];
  const [row] = await owner("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)]);
  await owner('SELECT app.confirm_supplier_invoice($1)', [row!.id]);
  return row!.id;
}

it('Art. 193 through Fastify: writes still answer exactly { id }; payments.write_warning gives the flag saved by each write', async () => {
  const oldClientAnswer = z.strictObject({ id: z.uuid() }); // what a browser on 1d63d256 parses
  const owner = (sql: string, args: unknown[] = []) => t.asUser(B.as('owner'), (q) => q<{ id: string }>(sql, args));
  await t.asAdmin((q) => q("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [B.p.supplier]));
  const paidOn = (await t.asAdmin(q => q<{ day: string }>('SELECT app.today()::text AS day')))[0]!.day;
  const bill = (gross: number) => confirmedSupplierBill(B, gross, paidOn);
  const [box] = await owner("SELECT app.create_cash_register('Caisse 193') AS id");
  await owner("SELECT app.post_cash_movement($1,'opening',1000000,$2)", [box!.id, paidOn]);
  const fin = tok(B, 'finance');
  const warned = async (clientEventId: string) =>
    (await app.inject({ method: 'POST', url: '/v1/op/payments.write_warning', headers: bearer(fin), payload: { clientEventId } })).json() as { data: { art193Warning: boolean } };
  const write = async (name: string, payload: object) => {
    const res = await op(name, fin, payload);
    expect(res.status).toBe(200);
    expect(oldClientAnswer.safeParse(res.body.data).success).toBe(true);
    return res.body.data!.id;
  };
  // Supplier payment on a MAD 24,000 bill, then on a MAD 6,000 bill.
  const large = randomUUID();
  await write('supplier_payments.record', { clientEventId: large, supplierId: B.p.supplier, method: 'cash', amountCentimes: 100, paidOn,
    cashRegisterId: box!.id, allocations: [{ documentId: await bill(2_400_000), amountCentimes: 100 }] });
  expect((await warned(large)).data.art193Warning).toBe(true);
  const small = randomUUID();
  await write('supplier_payments.record', { clientEventId: small, supplierId: B.p.supplier, method: 'cash', amountCentimes: 100, paidOn,
    cashRegisterId: box!.id, allocations: [{ documentId: await bill(600_000), amountCentimes: 100 }] });
  expect((await warned(small)).data.art193Warning).toBe(false);
  // An advance (no warning), applied later to a large bill (warning on the allocation).
  const adv = randomUUID();
  const advanceId = await write('supplier_payments.record', { clientEventId: adv, supplierId: B.p.supplier, method: 'cash', amountCentimes: 100, paidOn, cashRegisterId: box!.id });
  expect((await warned(adv)).data.art193Warning).toBe(false);
  const applied = randomUUID();
  await write('supplier_payments.allocate', { clientEventId: applied, paymentId: advanceId, documentId: await bill(2_400_000), amountCentimes: 100 });
  expect((await warned(applied)).data.art193Warning).toBe(true);
  expect((await warned(adv)).data.art193Warning).toBe(false);
  // MAD 1 cash receipt against a MAD 24,000 customer invoice.
  const sales = tok(B, 'ventes');
  const inv = (await op('invoices.create', sales, { clientEventId: randomUUID(), customerId: B.p.customer,
    lines: [{ description: 'Lot', qty: 1, unitPriceCentimes: 2_000_000, vatRateBp: 2000 }] })).body.data!.id;
  const check = (await op('invoices.request_check', sales, { invoiceId: inv })).body.data as unknown as { checkId: string };
  await op('checks.decide', tok(B, 'checker'), { checkId: check.checkId, approve: true });
  expect((await op('invoices.post', sales, { invoiceId: inv })).status).toBe(200);
  const receipt = randomUUID();
  await write('payments.record', { clientEventId: receipt, customerId: B.p.customer, method: 'cash', amountCentimes: 100, paidOn,
    cashRegisterId: box!.id, allocations: [{ documentId: inv, amountCentimes: 100 }] });
  expect((await warned(receipt)).data.art193Warning).toBe(true);
});

it('reads the original warning after a 503 on a committed MAD 24,000 bill without repeating the cash payment', async () => {
  const c = await seedInvoicing(t, randomUUID());
  await t.asAdmin(q => q("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]));
  const owner = (sql: string, args: unknown[] = []) => t.asUser(c.as('owner'), q => q<{ id: string }>(sql, args));
  const [box] = await owner("SELECT app.create_cash_register('Caisse 193') AS id");
  const day = '2026-09-01';
  await owner("SELECT app.post_cash_movement($1,'opening',10000,$2)", [box!.id, day]);
  const doc = await confirmedSupplierBill(c, 2400000, day);
  const clientEventId = randomUUID();
  let reads = 0;
  const server = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  server.addHook('onRequest', async (req, reply) => {
    if (req.url === '/v1/op/payments.write_warning' && ++reads === 1) return reply.code(503).send();
  });
  const post = (name: string, payload: object) =>
    server.inject({ method: 'POST', url: '/v1/op/' + name, headers: bearer(tok(c, 'finance')), payload });
  try {
    const paid = await post('supplier_payments.record', { clientEventId, supplierId: c.p.supplier, method: 'cash',
      amountCentimes: 100, paidOn: day, cashRegisterId: box!.id, allocations: [{ documentId: doc, amountCentimes: 100 }] });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().data).toEqual({ id: expect.any(String) });
    expect((await post('payments.write_warning', { clientEventId })).statusCode).toBe(503);
    const retry = await post('payments.write_warning', { clientEventId });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().data).toEqual({ art193Warning: true });
    expect(await t.asAdmin(q => q('SELECT id FROM payments WHERE company_id=$1', [c.co.companyId]))).toEqual([paid.json().data]);
    expect(await t.asAdmin(q => q('SELECT company_id FROM ledger_settings WHERE company_id=$1 AND live', [c.co.companyId]))).toEqual([]);
  } finally {
    await server.close();
  }
});

// 0911 (#153): the lots are part of the credit_notes.create event; a replay with other lots never re-writes them.
it('credit_notes.create: identical replay -> same id; the same clientEventId with another lot -> 400 invalid_event, the lot untouched', async () => {
  const c = await seedInvoicing(t, 'Lots 153');
  const admin = <T extends Record<string, unknown>>(sql: string, p: unknown[]) => t.asAdmin((q) => q<T>(sql, p));
  const oil = (await admin<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'HUILE', 'Huile', 'test/lot.jpg', $2, true) RETURNING id::text AS id`,
    [c.co.companyId, c.cat.piece]))[0]!.id;
  const lot = async (n: string) => (await admin<{ id: string }>(
    `INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, $3) RETURNING id::text AS id`, [c.co.companyId, oil, n]))[0]!.id;
  const lotA = await lot('A');
  const lotB = await lot('B');
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', 5, 5000, 'test', NULL)`, [oil, c.cat.warehouse, lotA]));
  const sale = await createInvoice(t, c.as('office'), c.p.customer, [{ item_id: oil, qty: 2, unit_price_centimes: 6000, vat_rate_bp: 2000 }]);
  await approveInvoiceText(t, c, sale);
  await postInvoice(t, c.as('office'), sale, c.cat.warehouse);
  const line = (await admin<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [sale]))[0]!.id;
  const body = (batchId: string) => ({ clientEventId: ev, invoiceId: sale, lines: [{ invoiceLineId: line, qty: 1, returnTo: 'stock', batchId }] });
  const ev = randomUUID();
  const a = await op('credit_notes.create', tok(c, 'ventes'), body(lotA));
  expect(a.status).toBe(200);
  expect((await op('credit_notes.create', tok(c, 'ventes'), body(lotA))).body.data!.id).toBe(a.body.data!.id);
  expect(await op('credit_notes.create', tok(c, 'ventes'), body(lotB))).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
  expect(await admin<{ b: string }>('SELECT return_batch_id::text AS b FROM invoice_lines WHERE invoice_id = $1', [a.body.data!.id])).toEqual([{ b: lotA }]);
  expect(await count(`SELECT count(*)::int AS n FROM invoices WHERE kind = 'credit_note' AND company_id = $1`, [c.co.companyId])).toBe(1);
});
