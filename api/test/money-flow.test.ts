// Money writes (REVIEW STOP): replay with the same clientEventId writes nothing twice, a reused id of
// another kind is refused, step-up expiry, roles, another company's documents.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let inv = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 6 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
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
  const id = (await op('invoices.create', ventes, { customerId: c.p.customer, lines: [{ description: 'Pose', qty: 2, unitPriceCentimes: price, vatRateBp: 2000 }] })).body.data!.id;
  const check = (await op('invoices.request_check', ventes, { invoiceId: id })).body.data as unknown as { checkId: string };
  await op('checks.decide', tok(c, 'checker'), { checkId: check.checkId, approve: true });
  expect((await op('invoices.post', ventes, { invoiceId: id })).status).toBe(200);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  inv = await postedInvoice(L, 50000); // TTC 120000
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const pay = (ev: string, amount = 60000, alloc = inv) => ({
  clientEventId: ev,
  customerId: L.p.customer,
  method: 'transfer',
  amountCentimes: amount,
  paidOn: new Date().toISOString().slice(0, 10),
  allocations: [{ documentId: alloc, amountCentimes: amount }],
});

describe('money writes', () => {
  it('payments.record: allocated to the invoice; the same clientEventId again (even another amount) -> same id, one payment', async () => {
    const ev = randomUUID();
    const a = await op('payments.record', tok(L, 'finance'), pay(ev));
    expect(a.status).toBe(200);
    const b = await op('payments.record', tok(L, 'finance'), pay(ev, 1000));
    expect(b.body.data!.id).toBe(a.body.data!.id);
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [L.co.companyId])).toBe(1);
    const p = (await op('payments.get', tok(L, 'finance'), { paymentId: a.body.data!.id })).body.data as unknown as { amountCentimes: number; allocatedCentimes: number };
    expect(p).toMatchObject({ amountCentimes: 60000, allocatedCentimes: 60000 });
    // The same event id for another kind of write -> invalid_event, nothing written.
    const s = await op('supplier_payments.record', tok(L, 'finance'), { ...pay(ev), customerId: undefined, supplierId: L.p.supplier, allocations: [] });
    expect(s).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
  });

  it('step-up: a PIN check 6 minutes old -> 401 pin_required on all four; roles without the code -> 403', async () => {
    const stale = tok(L, 'finance', false);
    for (const [name, body] of [
      ['payments.record', pay(randomUUID(), 100)],
      ['supplier_payments.record', { ...pay(randomUUID(), 100), customerId: undefined, supplierId: L.p.supplier, allocations: [] }],
      ['credit_notes.create', { clientEventId: randomUUID(), invoiceId: inv, lines: [{ invoiceLineId: randomUUID(), qty: 1 }] }],
      ['bills.confirm', { clientEventId: randomUUID(), billId: randomUUID() }],
    ] as const) {
      expect(await op(name, stale, body), name).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    }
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
