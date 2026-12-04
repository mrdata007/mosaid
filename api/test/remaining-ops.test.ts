// 0055 ops (REVIEW STOP: money): credit_notes.post, payments.set_status / supplier_payments.set_status
// (cheque / LCN cleared, bounced), bills.reject, purchase_orders.close, and the client_events purge.
// Replays with the same clientEventId change nothing; other content -> invalid_event; state errors;
// another company -> 404; roles without the code -> 403; step-up where the op moves money.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { purgeEvents } from '../src/cli/purge-events.js';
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

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: Record<string, unknown>; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const code = (r: Res) => [r.status, r.body.code];
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
let todayDay = ''; // the database's day (set in beforeAll), not the machine clock's
const today = () => todayDay;

async function postedInvoice(c: InvoicingCo, price: number): Promise<string> {
  const ventes = tok(c, 'ventes');
  const id = (await op('invoices.create', ventes, { clientEventId: randomUUID(), customerId: c.p.customer, lines: [{ description: 'Pose', qty: 2, unitPriceCentimes: price, vatRateBp: 2000 }] })).body.data!
    .id as string;
  const check = (await op('invoices.request_check', ventes, { invoiceId: id })).body.data as { checkId: string };
  await op('checks.decide', tok(c, 'checker'), { checkId: check.checkId, approve: true });
  expect((await op('invoices.post', ventes, { invoiceId: id })).status).toBe(200);
  return id;
}
async function draftCreditNote(c: InvoicingCo, invoiceId: string, qty = 1): Promise<string> {
  const line = (await sql<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [invoiceId]))[0]!.id;
  const r = await op('credit_notes.create', tok(c, 'ventes'), { clientEventId: randomUUID(), invoiceId, lines: [{ invoiceLineId: line, qty }] });
  expect(r.status).toBe(200);
  return r.body.data!.id as string;
}
const proposedBill = async (c: InvoicingCo) =>
  (
    await t.asUser(c.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: `F-${randomUUID().slice(0, 6)}`, invoice_date: '2026-01-15', total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Service', line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    )
  )[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  todayDay = await dbTodayAwayFromMidnight(t);
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('credit_notes.post', () => {
  it('draft -> posted with a number; replay -> same id, posted once; other note with the same event -> invalid_event; new event -> already_decided', async () => {
    const inv = await postedInvoice(L, 50000);
    const cn = await draftCreditNote(L, inv);
    const ev = randomUUID();
    const a = await op('credit_notes.post', tok(L, 'ventes'), { clientEventId: ev, creditNoteId: cn });
    expect(a).toEqual({ status: 200, body: { data: { id: cn } } });
    expect(await op('credit_notes.post', tok(L, 'ventes'), { clientEventId: ev, creditNoteId: cn })).toEqual(a);
    const row = (await sql<{ s: string; n: number | null; d: string | null }>('SELECT status::text AS s, number AS n, display_number AS d FROM invoices WHERE id = $1', [cn]))[0]!;
    expect(row.s).toBe('posted');
    expect(row.n).toBe(1);
    expect(row.d).toMatch(/^AV/);
    const other = await draftCreditNote(L, inv);
    expect(code(await op('credit_notes.post', tok(L, 'ventes'), { clientEventId: ev, creditNoteId: other }))).toEqual([400, 'invalid_event']);
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [other]))[0]!.s).toBe('draft');
    expect(code(await op('credit_notes.post', tok(L, 'ventes'), { clientEventId: randomUUID(), creditNoteId: cn }))).toEqual([409, 'already_decided']);
    // The second credit note (1 more) is still within the invoice (qty 2): it posts as number 2.
    expect((await op('credit_notes.post', tok(L, 'ventes'), { clientEventId: randomUUID(), creditNoteId: other })).status).toBe(200);
    // Nothing left to credit on the invoice: a third credit note is refused.
    const line = (await sql<{ id: string }>('SELECT id::text AS id FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!.id;
    expect(code(await op('credit_notes.create', tok(L, 'ventes'), { clientEventId: randomUUID(), invoiceId: inv, lines: [{ invoiceLineId: line, qty: 1 }] }))).toEqual([
      400,
      'over_credit',
    ]);
  });

  it('PIN above 5 000 DH TTC (6 minutes old -> pin_required; 2026-12-04), roles without sales.post -> 403, another company -> 404, an invoice -> invalid_event', async () => {
    const inv = await postedInvoice(L, 600_000);
    const cn = await draftCreditNote(L, inv);
    expect(code(await op('credit_notes.post', tok(L, 'ventes', false), { clientEventId: randomUUID(), creditNoteId: cn }))).toEqual([401, 'pin_required']);
    for (const r of ['worker', 'achats', 'magasin'] as const) {
      expect([r, ...code(await op('credit_notes.post', tok(L, r), { clientEventId: randomUUID(), creditNoteId: cn }))]).toEqual([r, 403, 'forbidden_role']);
    }
    expect(code(await op('credit_notes.post', tok(B, 'owner'), { clientEventId: randomUUID(), creditNoteId: cn }))).toEqual([404, 'not_found']);
    expect(code(await op('credit_notes.post', tok(L, 'owner'), { clientEventId: randomUUID(), creditNoteId: inv }))).toEqual([400, 'invalid_event']);
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [cn]))[0]!.s).toBe('draft');
    // under the threshold (a 300 DH invoice credited) a 6-minute-old PIN posts the credit note
    const small = await draftCreditNote(L, await postedInvoice(L, 30000));
    expect((await op('credit_notes.post', tok(L, 'ventes', false), { clientEventId: randomUUID(), creditNoteId: small })).status).toBe(200);
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [small]))[0]!.s).toBe('posted');
  });
});

describe('payments.set_status / supplier_payments.set_status', () => {
  it('customer cheque: cleared (replay same, other status same event -> invalid_event), then bounced releases the allocation', async () => {
    const inv = await postedInvoice(L, 10000); // TTC 24000
    const fin = tok(L, 'finance');
    const p = await op('payments.record', fin, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cheque',
      amountCentimes: 24000,
      paidOn: today(),
      instrument: { instrumentNumber: 'CHQ-9' },
      allocations: [{ documentId: inv, amountCentimes: 24000 }],
    });
    expect(p.status).toBe(200);
    const pid = p.body.data!.id as string;
    const ev = randomUUID();
    const cleared = { clientEventId: ev, paymentId: pid, status: 'cleared', statusOn: today() };
    expect(await op('payments.set_status', fin, cleared)).toEqual({ status: 200, body: { data: { id: pid } } });
    expect(await op('payments.set_status', fin, cleared)).toEqual({ status: 200, body: { data: { id: pid } } });
    expect(code(await op('payments.set_status', fin, { ...cleared, status: 'bounced' }))).toEqual([400, 'invalid_event']);
    const hist = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM payment_status_history WHERE payment_id = $1 AND status = 'cleared'`, [pid]);
    expect(hist[0]!.n).toBe(1);
    let got = (await op('payments.get', fin, { paymentId: pid })).body.data as { status: string; allocatedCentimes: number };
    expect(got).toMatchObject({ status: 'cleared', allocatedCentimes: 24000 });
    // A cleared cheque may still bounce: the invoice is owed again.
    expect((await op('payments.set_status', fin, { ...cleared, clientEventId: randomUUID(), status: 'bounced' })).status).toBe(200);
    got = (await op('payments.get', fin, { paymentId: pid })).body.data as { status: string; allocatedCentimes: number };
    expect(got).toMatchObject({ status: 'bounced', allocatedCentimes: 0 });
    // bounced is final.
    expect(code(await op('payments.set_status', fin, { ...cleared, clientEventId: randomUUID() }))).toEqual([409, 'invalid_transition']);
  });

  it('LCN in the future -> invalid_date; transfer -> invalid_transition; supplier op on a customer payment -> not_found', async () => {
    const fin = tok(L, 'finance');
    const lcn = (await op('payments.record', fin, {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'lcn', amountCentimes: 500, paidOn: today(),
      instrument: { instrumentNumber: 'LCN-9', dueDate: '2099-01-31' },
    })).body.data!.id as string;
    expect(code(await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: lcn, status: 'cleared', statusOn: '2099-01-31' }))).toEqual([400, 'invalid_date']);
    expect(code(await op('supplier_payments.set_status', fin, { clientEventId: randomUUID(), paymentId: lcn, status: 'cleared', statusOn: today() }))).toEqual([404, 'not_found']);
    const tr = (await op('payments.record', fin, { clientEventId: randomUUID(), customerId: L.p.customer, method: 'transfer', amountCentimes: 500, paidOn: today() })).body
      .data!.id as string;
    expect(code(await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: tr, status: 'bounced', statusOn: today() }))).toEqual([409, 'invalid_transition']);
    expect(code(await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: lcn, status: 'recorded', statusOn: today() }))).toEqual([400, 'invalid_input']);
    expect((await op('payments.set_status', fin, { clientEventId: randomUUID(), paymentId: lcn, status: 'cleared', statusOn: today() })).status).toBe(200);
  });

  it('supplier cheque bounced by achats; customer op on it -> not_found; step-up; ventes on supplier payments -> 403; company B -> 404', async () => {
    const ach = tok(L, 'achats');
    const s = await op('supplier_payments.record', ach, {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'cheque', amountCentimes: 700, paidOn: today(), instrument: { instrumentNumber: 'S-1' },
    });
    expect(s.status).toBe(200);
    const sid = s.body.data!.id as string;
    const body = { clientEventId: randomUUID(), paymentId: sid, status: 'bounced', statusOn: today() };
    expect(code(await op('supplier_payments.set_status', tok(L, 'ventes'), body))).toEqual([403, 'forbidden_role']);
    expect(code(await op('supplier_payments.set_status', tok(B, 'finance'), body))).toEqual([404, 'not_found']);
    expect(code(await op('payments.set_status', tok(L, 'finance'), { ...body, clientEventId: randomUUID() }))).toEqual([404, 'not_found']);
    // PIN reduction 2026-12-04: bouncing a 7 DH supplier payment is under the 10 000 DH threshold: a 6-minute-old PIN does it
    expect(await op('supplier_payments.set_status', tok(L, 'achats', false), body)).toEqual({ status: 200, body: { data: { id: sid } } });
    expect(await op('supplier_payments.set_status', ach, body)).toEqual({ status: 200, body: { data: { id: sid } } });
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM payments WHERE id = $1', [sid]))[0]!.s).toBe('bounced');
  });
});

describe('bills.reject / purchase_orders.close', () => {
  it('bills.reject: proposed -> rejected; again -> already_decided; ventes -> 403; company B -> 404', async () => {
    const bill = await proposedBill(L);
    expect(code(await op('bills.reject', tok(L, 'ventes'), { billId: bill }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('bills.reject', tok(B, 'owner'), { billId: bill }))).toEqual([404, 'not_found']);
    expect(await op('bills.reject', tok(L, 'achats'), { billId: bill })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM supplier_invoices WHERE id = $1', [bill]))[0]!.s).toBe('rejected');
    expect(code(await op('bills.reject', tok(L, 'achats'), { billId: bill }))).toEqual([409, 'already_decided']);
    expect(code(await op('bills.confirm', tok(L, 'owner'), { clientEventId: randomUUID(), billId: bill }))).toEqual([409, 'already_decided']);
  });

  it('purchase_orders.close: sent -> closed; again or on a draft -> invalid_transition; ventes -> 403; company B -> 404', async () => {
    const ach = tok(L, 'achats');
    const lines = [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 2, lineTotalCentimes: 2400, vatCentimes: 400 }];
    const draft = (await op('purchase_orders.create', ach, { clientEventId: randomUUID(), supplierId: L.p.supplier, lines })).body.data!.id as string;
    expect(code(await op('purchase_orders.close', ach, { purchaseOrderId: draft }))).toEqual([409, 'invalid_transition']);
    expect((await op('purchase_orders.send', ach, { clientEventId: randomUUID(), purchaseOrderId: draft })).status).toBe(200);
    expect(code(await op('purchase_orders.close', tok(L, 'ventes'), { purchaseOrderId: draft }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('purchase_orders.close', tok(B, 'owner'), { purchaseOrderId: draft }))).toEqual([404, 'not_found']);
    expect(await op('purchase_orders.close', ach, { purchaseOrderId: draft })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM purchase_orders WHERE id = $1', [draft]))[0]!.s).toBe('closed');
    expect(code(await op('purchase_orders.close', ach, { purchaseOrderId: draft }))).toEqual([409, 'invalid_transition']);
  });
});

describe('client_events purge (admin script)', () => {
  it('deletes rows older than N days in every company, keeps the rest; N < 30 refused; app_user cannot call it', async () => {
    const old = randomUUID();
    const recent = randomUUID();
    await sql(
      `INSERT INTO client_events (company_id, client_event_id, kind, result_id, request_hash, user_id, created_at)
       VALUES ($1, $2, 'po_cancel', gen_random_uuid(), 'h', $3, now() - interval '120 days'),
              ($4, gen_random_uuid(), 'po_cancel', gen_random_uuid(), 'h', $5, now() - interval '100 days'),
              ($1, $6, 'po_cancel', gen_random_uuid(), 'h', $3, now() - interval '10 days')`,
      [L.co.companyId, old, L.co.userIds.owner, B.co.companyId, B.co.userIds.owner, recent],
    );
    const before = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM client_events'))[0]!.n;
    await expect(purgeEvents(t.db, 29)).rejects.toThrow('invalid_input');
    await expect(t.db.query('SELECT app.purge_client_events(10)')).rejects.toThrow(/invalid_input/);
    expect(await purgeEvents(t.db, 90)).toBe(2);
    const left = await sql<{ id: string }>('SELECT client_event_id::text AS id FROM client_events WHERE client_event_id = ANY($1::uuid[])', [[old, recent]]);
    expect(left.map((r) => r.id)).toEqual([recent]);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM client_events'))[0]!.n).toBe(before - 2);
    await expect(t.asUser(L.as('owner'), (q) => q('SELECT app.purge_client_events(90)'))).rejects.toThrow(/permission denied/);
  });
});
