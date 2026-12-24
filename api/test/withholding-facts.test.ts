// 1614 through the API: the withholding advice, the nature of a bill in the draft operations, and the opt-in fiscal reads.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
type Data = Record<string, unknown>;
async function op(role: Role, name: string, payload: object, co = c): Promise<{ status: number; body: { data?: Data | null; code?: string } }> {
  const k = `${co.co.companyId}.${role}`;
  contexts.set(k, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false });
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(k), payload });
  return { status: res.statusCode, body: res.json() as { data?: Data | null; code?: string } };
}
const read = async (name: string, payload: object) => {
  const r = await op('owner', name, payload);
  expect(r.status).toBe(200);
  return r.body.data!;
};

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier RAS');
  other = await seedInvoicing(t, 'Autre RAS');
  await t.asAdmin((q) => q("UPDATE suppliers SET is_company=false,tax_id='12233' WHERE company_id=$1", [c.co.companyId]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const day = '2026-09-01';
const bill = (extra: object = {}) => ({
  clientEventId: randomUUID(), fileId: null, kind: 'invoice',
  header: { supplierId: c.p.supplier, supplierRef: randomUUID().slice(0, 8), invoiceDate: day, totalCentimes: 600000, vatCentimes: 100000 },
  lines: [{ description: 'Pose', lineTotalCentimes: 600000, vatCentimes: 100000, vatRateBp: 2000 }], ...extra,
});

it('sends the nature with the draft and with its changes', async () => {
  const input = bill({ fiscalOperation: 'LISTED_SERVICE' });
  const { id } = await read('bills.propose', input);
  expect((await read('bills.propose', input)).id).toBe(id);
  expect((await read('bills.get', { billId: id })).fiscalOperation).toBe('LISTED_SERVICE');
  const revision = (await read('bills.get', { billId: id, withRevision: true })).revision;
  const change = { billId: id, header: input.header, lines: null, fiscalOperation: 'EQUIPMENT_WORKS', clientEventId: randomUUID(), expectedRevision: revision };
  const saved = await op('owner', 'bills.update', change);
  expect(saved.status).toBe(200);
  expect((await op('owner', 'bills.update', change)).body).toEqual(saved.body);
  expect((await op('owner', 'bills.update', { ...change, fiscalOperation: 'GOODS' })).body.code).toBe('invalid_event');
  expect((await read('bills.get', { billId: id })).fiscalOperation).toBe('EQUIPMENT_WORKS');
});

it('gives the advice of a confirmed bill, and corrects its nature', async () => {
  const id = await t.asUser(c.as('owner'), async (q) => {
    const input = bill();
    const [row] = await q<{ id: string }>("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id", [randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-1', invoice_date: day, total_centimes: 600000, vat_centimes: 100000 }),
      JSON.stringify(input.lines.map((l) => ({ description: l.description, line_total_centimes: l.lineTotalCentimes, vat_centimes: l.vatCentimes, vat_rate_bp: l.vatRateBp })))]);
    await q("SELECT app.set_cgi_operation('out',$1,'EQUIPMENT_WORKS')", [row!.id]);
    await q('SELECT app.confirm_supplier_invoice($1)', [row!.id]);
    return row!.id;
  });
  const ask = { direction: 'out', documentId: id, paidOn: day };
  expect(await read('fiscal.withholding_advice', ask)).toEqual({
    grossCentimes: 600000, withheldCentimes: 100000, netCentimes: 500000, reason: 'works', certificateValid: false, presumed: false, required: false,
  });
  expect(await read('fiscal.withholding_advice', { ...ask, grossCentimes: 300000 })).toMatchObject({ withheldCentimes: 50000, netCentimes: 250000 });
  expect(await read('fiscal.withholding_advice', { ...ask, amountCentimes: 250000 })).toMatchObject({ grossCentimes: 300000, netCentimes: 250000 });
  expect((await op('owner', 'fiscal.withholding_advice', { ...ask, amountCentimes: 250000, grossCentimes: 300000 })).body.code).toBe('invalid_event');
  // Another company learns nothing; the wrong direction's right is not enough.
  expect((await op('owner', 'fiscal.withholding_advice', ask, other)).body.data).toBeNull();
  expect((await op('chef_chantier', 'fiscal.withholding_advice', ask)).status).toBe(403);

  // The correction after the confirmation goes through the existing operation.
  expect((await op('owner', 'fiscal.set_purchase_operation', { id, operation: 'GOODS' })).status).toBe(200);
  expect((await op('owner', 'fiscal.withholding_advice', ask)).body.data).toBeNull();
  expect((await op('owner', 'fiscal.set_purchase_operation', { id, operation: 'EQUIPMENT_WORKS' })).status).toBe(200);

  // Paid whole although VAT is to be withheld: only the plain amount, and only « true ».
  const pay = (amount: number, fiscal: object) => op('owner', 'supplier_payments.record', {
    clientEventId: randomUUID(), supplierId: c.p.supplier, method: 'transfer', amountCentimes: amount, paidOn: day,
    allocations: [{ documentId: id, amountCentimes: amount, fiscal }],
  });
  expect((await pay(600000, { withoutWithholding: false })).status).toBe(400);
  expect((await pay(500000, { grossCentimes: 600000, certificateRef: 'RAS', withoutWithholding: true })).body.code).toBe('invalid_event');
  const paid = await pay(600000, { withoutWithholding: true });
  expect(paid.status).toBe(200);
  const [row] = await t.asAdmin((q) => q<{ f: Data }>('SELECT fiscal_evidence AS f FROM payment_allocations WHERE payment_id=$1', [paid.body.data!.id]));
  expect(row!.f).toMatchObject({ without_withholding: true, ras_due_bp: 10000, ras: 0 });
});

it('refuses a nature on a credit note', async () => {
  const r = await op('owner', 'bills.propose', bill({ kind: 'credit_note', fiscalOperation: 'GOODS' }));
  expect(r.status).toBe(400);
});

it('gives the fiscal facts only when asked, so that an older page keeps its answer', async () => {
  expect(await read('company.legal_get', {})).not.toHaveProperty('fiscal');
  expect((await read('company.legal_get', { withFiscal: true })).fiscal).toEqual({
    kind: 'PRIVATE_ASSUJETTI', publicProcurement: true, turnoverCentimes: null, arfIssuedOn: null, arfWasRecorded: false,
  });
  expect(await read('customers.get', { customerId: c.p.customer })).not.toHaveProperty('fiscal');
  expect((await read('customers.get', { customerId: c.p.customer, withFiscal: true })).fiscal).toMatchObject({ kind: 'PRIVATE_ASSUJETTI', turnoverCentimes: null });
  expect(await read('suppliers.get', { supplierId: c.p.supplier })).not.toHaveProperty('vatWithholding');
  expect((await read('suppliers.get', { supplierId: c.p.supplier, withFiscal: true })).vatWithholding).toEqual({ worksBp: 10000, servicesBp: 0, servicesPresumed: false }); // the draft of the first test
});
