// MONEY: an invoice names the credit notes posted on it (invoices.get creditNotes), so what the screen shows adds up:
//   Total TTC (deposits already off) - credit notes - payments = Montant dû, or a credit in the client's favour.
// The reported case (2026-12-22): 70 176,00 TTC, 68 640,00 owed, "Partiellement réglé" without any payment: the
// 1 536,00 was a credit note the invoice never mentioned. The amounts owed were right and stay the database's
// (app.document_open): nothing is computed here, only read. Test figures only, in centimes.
import { randomUUID } from 'node:crypto';
import { invoicesGet, type OpOutput } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
const read = (c: InvoicingCo, id: string, role: Role = 'owner') => data<Invoice>('invoices.get', tok(c, role), { invoiceId: id });

type Line = { description: string; ht: number; rateBp?: number; orderLineId?: string };
async function post(c: InvoicingCo, invoiceId: string): Promise<void> {
  const owner = tok(c, 'owner');
  const missing = await data<{ firstInvoice: boolean }>('invoices.missing_checks', owner, { invoiceId });
  if (missing.firstInvoice) {
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  }
  await data('invoices.post', owner, { invoiceId });
}
/** A posted invoice, one unit per line (HT prices). */
async function invoice(c: InvoicingCo, lines: Line[], salesOrderId?: string): Promise<string> {
  const { id } = await data<{ id: string }>('invoices.create', tok(c, 'owner'), {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    ...(salesOrderId ? { salesOrderId } : {}),
    lines: lines.map((l) => ({
      description: l.description, qty: 1, unitPriceCentimes: l.ht, vatRateBp: l.rateBp ?? 2000, ...(l.orderLineId ? { salesOrderLineId: l.orderLineId } : {}),
    })),
  });
  await post(c, id);
  return id;
}
/** A credit note of `qty` (one unit = the whole line) of the line so described; posted unless `draft`. */
async function credit(c: InvoicingCo, invoiceId: string, description: string, qty = 1, draft = false): Promise<string> {
  const owner = tok(c, 'owner');
  const line = (await read(c, invoiceId)).lines.find((l) => l.description === description)!;
  const { id } = await data<{ id: string }>('credit_notes.create', owner, { clientEventId: randomUUID(), invoiceId, lines: [{ invoiceLineId: line.lineId, qty }], date: null });
  if (!draft) await data('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: id });
  return id;
}
const pay = (c: InvoicingCo, invoiceId: string, amountCentimes: number) =>
  data<{ id: string }>('payments.record', tok(c, 'owner'), {
    clientEventId: randomUUID(), customerId: c.p.customer, method: 'transfer', amountCentimes, paidOn: today, allocations: [{ documentId: invoiceId, amountCentimes }],
  });

/** The total minus every credit note and payment the answer names: it must be what the database says is owed. */
const addsUpTo = (r: Invoice): number =>
  r.ttcCentimes
  - (r.creditNotes ?? []).reduce((n, x) => n + x.ttcCentimes, 0)
  - r.payments.filter((p) => !p.released).reduce((n, p) => n + p.amountCentimes + (p.withheldCentimes ?? 0), 0);

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Avoirs', { live: true });
  B = await seedInvoicing(t, 'Atelier Voisin', { live: true });
  for (const c of [L, B]) {
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await t.asAdmin((q) =>
      q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`, [c.co.companyId]),
    );
  }
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('invoices.get: the credit notes posted on the invoice', () => {
  it('the reported case: 70 176,00 TTC, a credit note of 1 536,00, 68 640,00 owed and no payment', async () => {
    const inv = await invoice(L, [{ description: 'Pose', ht: 128_000 }, { description: 'Cuisine', ht: 5_720_000 }]);
    const before = await read(L, inv);
    expect(before).toMatchObject({ htCentimes: 5_848_000, vatCentimes: 1_169_600, ttcCentimes: 7_017_600, openCentimes: 7_017_600, paymentState: 'not_paid' });
    // nothing to name yet: the key is absent, the answer is the one an older open tab knows
    expect(before).not.toHaveProperty('creditNotes');

    // a draft credit note takes nothing off: not named, the amount owed unchanged
    const cn = await credit(L, inv, 'Pose', 1, true);
    const drafted = await read(L, inv);
    expect(drafted).not.toHaveProperty('creditNotes');
    expect(drafted.openCentimes).toBe(7_017_600);

    await data('credit_notes.post', tok(L, 'owner'), { clientEventId: randomUUID(), creditNoteId: cn });
    const after = await read(L, inv);
    const note = await read(L, cn);
    expect(note).toMatchObject({ kind: 'credit_note', status: 'posted', ttcCentimes: 153_600, corrects: { invoiceId: inv } });
    expect(note.displayNumber).toMatch(/^AV-\d{4}-\d{4}$/);
    expect(after.creditNotes).toEqual([{ creditNoteId: cn, displayNumber: note.displayNumber, invoiceDate: note.invoiceDate, ttcCentimes: 153_600 }]);
    // the figures of the invoice itself have not moved; what is owed was already right
    expect(after).toMatchObject({ ttcCentimes: 7_017_600, openCentimes: 6_864_000, creditCentimes: 0, paymentState: 'partial', payments: [] });
    expect(addsUpTo(after)).toBe(6_864_000);
    // the credit note names its invoice (corrects), no credit note of its own
    expect(note).not.toHaveProperty('creditNotes');
  });

  it('two credit notes and a payment: each one named, oldest number first, and the total comes down to the amount owed', async () => {
    const inv = await invoice(L, [{ description: 'Porte', ht: 100_000 }, { description: 'Vitre', ht: 50_000, rateBp: 1000 }]);
    const first = await credit(L, inv, 'Porte', 0.25);
    await pay(L, inv, 70_000);
    const second = await credit(L, inv, 'Vitre', 0.1);
    const r = await read(L, inv);
    expect(r.ttcCentimes).toBe(175_000);
    expect(r.creditNotes?.map((x) => [x.creditNoteId, x.ttcCentimes])).toEqual([[first, 30_000], [second, 5_500]]);
    expect(r.payments.map((p) => [p.amountCentimes, p.released])).toEqual([[70_000, false]]);
    expect(r).toMatchObject({ openCentimes: 175_000 - 30_000 - 5_500 - 70_000, creditCentimes: 0, paymentState: 'partial' });
    expect(addsUpTo(r)).toBe(r.openCentimes);
  });

  it('a deposit, a credit note and a payment on one final invoice: all three are named and add up together', async () => {
    const owner = tok(L, 'owner');
    const lines = [{ description: 'Fabrication', ht: 100_000, rateBp: 2000 }, { description: 'Pose', ht: 50_000, rateBp: 1000 }];
    const order = (await t.asUser(L.as('owner'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [L.p.customer, JSON.stringify(lines.map((l) => ({ description: l.description, qty: 1, unit_price_centimes: l.ht, vat_rate_bp: l.rateBp })))]),
    ))[0]!.v;
    const { invoiceId: dep } = await data<{ invoiceId: string }>('invoices.create_deposit', owner, { clientEventId: randomUUID(), salesOrderId: order, mode: 'percent', percentBp: 3000, invoiceDate: null });
    await post(L, dep);
    const o = await data<{ lines: { orderLineId: string }[] }>('orders.get', owner, { orderId: order });
    const fin = await invoice(L, lines.map((l, i) => ({ ...l, orderLineId: o.lines[i]!.orderLineId })), order);
    const cn = await credit(L, fin, 'Fabrication', 0.2);
    await pay(L, fin, 40_000);

    const r = await read(L, fin);
    // the order's 1 750,00 minus the deposit's 525,00 = 1 225,00 on the final invoice
    expect(r.ttcCentimes).toBe(175_000 - 52_500);
    expect(r.deductions?.map((d) => [d.invoiceId, d.ttcCentimes])).toEqual([[dep, -52_500]]);
    const note = await read(L, cn);
    expect(r.creditNotes).toEqual([{ creditNoteId: cn, displayNumber: note.displayNumber, invoiceDate: today, ttcCentimes: note.ttcCentimes }]);
    expect(note.ttcCentimes).toBeGreaterThan(0);
    expect(r).toMatchObject({ openCentimes: 122_500 - note.ttcCentimes - 40_000, creditCentimes: 0 });
    expect(addsUpTo(r)).toBe(r.openCentimes);

    // a credit note on the deposit invoice itself is named there, not on the final invoice
    const dep2 = (await data<{ invoiceId: string }>('invoices.create_deposit', owner, { clientEventId: randomUUID(), salesOrderId: (await t.asUser(L.as('owner'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [L.p.customer, JSON.stringify([{ description: 'Banc', qty: 1, unit_price_centimes: 100_000, vat_rate_bp: 2000 }])]),
    ))[0]!.v, mode: 'percent', percentBp: 5000, invoiceDate: null })).invoiceId;
    await post(L, dep2);
    const onDeposit = await credit(L, dep2, (await read(L, dep2)).lines[0]!.description);
    const d = await read(L, dep2);
    expect(d.creditNotes).toEqual([expect.objectContaining({ creditNoteId: onDeposit, ttcCentimes: 60_000 })]);
    expect(d).toMatchObject({ ttcCentimes: 60_000, openCentimes: 0, paymentState: 'credited' });
    expect(addsUpTo(d)).toBe(0);
  });

  it('paid in full, then credited: nothing owed, and what the client is owed is the server figure the total comes down to', async () => {
    const inv = await invoice(L, [{ description: 'Table', ht: 100_000 }, { description: 'Livraison', ht: 25_000 }]);
    await pay(L, inv, 150_000);
    await credit(L, inv, 'Livraison');
    const r = await read(L, inv);
    expect(r).toMatchObject({ ttcCentimes: 150_000, openCentimes: 0, creditCentimes: 30_000 });
    expect(r.creditNotes?.map((x) => x.ttcCentimes)).toEqual([30_000]);
    expect(addsUpTo(r)).toBe(-30_000);
  });

  it('VAT withheld by a public customer: the cash paid and the withheld part are both named, beside a credit note', async () => {
    // 100 000,00 HT + 20 000,00 VAT of a listed service; the State keeps 75 % of the VAT (CGI 2026). Half is settled:
    // 52 500,00 received + 7 500,00 withheld = 60 000,00 off the invoice, the amount app.document_open counts.
    const owner = tok(B, 'owner');
    await data('fiscal.set_customer', owner, { id: B.p.customer, kind: 'PUBLIC_ENTITY', publicProcurement: true, turnoverCentimes: null });
    const { id: inv } = await data<{ id: string }>('invoices.create', owner, {
      clientEventId: randomUUID(), customerId: B.p.customer, lines: [{ description: 'Conseil', qty: 1, unitPriceCentimes: 10_000_000, vatRateBp: 2000 }],
    });
    await data('fiscal.set_sale_operation', owner, { id: inv, operation: 'LISTED_SERVICE' });
    await post(B, inv);
    await data('payments.record', owner, {
      clientEventId: randomUUID(), customerId: B.p.customer, method: 'transfer', amountCentimes: 5_250_000, paidOn: today,
      allocations: [{ documentId: inv, amountCentimes: 5_250_000, fiscal: { grossCentimes: 6_000_000, certificateRef: 'RAS-2026-01' } }],
    });
    await credit(B, inv, 'Conseil', 0.1);
    const r = await read(B, inv);
    expect(r.payments.map((p) => [p.amountCentimes, p.withheldCentimes])).toEqual([[5_250_000, 750_000]]);
    expect(r).toMatchObject({ ttcCentimes: 12_000_000, openCentimes: 12_000_000 - 1_200_000 - 6_000_000, creditCentimes: 0 });
    expect(addsUpTo(r)).toBe(r.openCentimes);
    // an ordinary payment answers as before: nothing withheld, no key
    const plain = await invoice(L, [{ description: 'Chaise', ht: 10_000 }]);
    await pay(L, plain, 5_000);
    expect((await read(L, plain)).payments[0]).not.toHaveProperty('withheldCentimes');
  });

  it('1618: a customer who withholds more than the credited invoice still allows: recorded as he paid, the excess is said', async () => {
    const owner = tok(B, 'owner');
    await data('fiscal.set_customer', owner, { id: B.p.customer, kind: 'PUBLIC_ENTITY', publicProcurement: true, turnoverCentimes: null });
    const { id: inv } = await data<{ id: string }>('invoices.create', owner, {
      clientEventId: randomUUID(), customerId: B.p.customer, lines: [{ description: 'Conseil', qty: 1, unitPriceCentimes: 10_000_000, vatRateBp: 2000 }],
    });
    await data('fiscal.set_sale_operation', owner, { id: inv, operation: 'LISTED_SERVICE' });
    await post(B, inv);
    const record = (amountCentimes: number, grossCentimes: number, certificateRef: string) => data('payments.record', owner, {
      clientEventId: randomUUID(), customerId: B.p.customer, method: 'transfer', amountCentimes, paidOn: today,
      allocations: [{ documentId: inv, amountCentimes, fiscal: { grossCentimes, certificateRef } }],
    });
    await record(5_250_000, 6_000_000, 'RAS-2026-02');
    await credit(B, inv, 'Conseil', 0.45); // 11 000,00 of VAT left: 8 250,00 to withhold, 7 500,00 done
    const before = await read(B, inv);
    expect(before).not.toHaveProperty('withheldExcessCentimes');
    expect(before).not.toHaveProperty('withheldExcessMinCentimes');
    await record(500_000, 600_000, 'RAS-2026-03'); // 1 000,00 withheld where 750,00 were left
    const r = await read(B, inv);
    expect(r).toMatchObject({ openCentimes: 0, withheldExcessCentimes: 25_000 });
    expect(r.payments.map((p) => p.withheldCentimes)).toEqual([750_000, 100_000]);
    expect(await read(B, inv, 'checker')).not.toHaveProperty('withheldExcessCentimes');
  });

  it('rights: sales.view reads the credit notes it may already open, without any payment figure; another company reads nothing', async () => {
    const inv = await invoice(L, [{ description: 'Banc', ht: 100_000 }]);
    const cn = await credit(L, inv, 'Banc', 0.5);
    await pay(L, inv, 10_000);
    // checker: sales.view without payments.view
    const r = await read(L, inv, 'checker');
    expect(r.creditNotes).toEqual([expect.objectContaining({ creditNoteId: cn, ttcCentimes: 60_000 })]);
    expect(r).toMatchObject({ payments: [], openCentimes: null, creditCentimes: null, paymentState: null });
    expect((await read(L, cn, 'checker')).ttcCentimes).toBe(60_000);
    // achats: no sales.view, refused whole as before
    await expect(read(L, inv, 'achats')).rejects.toThrow(/invoices\.get 403/);
    expect(await read(B, inv)).toBeNull();
  });
});
