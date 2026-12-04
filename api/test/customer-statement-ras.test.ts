// #95 (MONEY): Relevé client (customers.statement) shows CGI 2026 RAS withholding (0900). The payment line stays the
// cash received; each allocation whose discharged gross is above the cash adds a 'ras' credit line (gross - cash),
// labelled by its certificate reference, so the statement closes like invoices.get, receivables.aging and
// customers.exposure. A released allocation (bounced cheque) gives its RAS back with a 'ras_reversed' debit.
// Synthetic Moroccan test values only (a public-entity customer, listed services: 75 % of the VAT withheld).
import { randomUUID } from 'node:crypto';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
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

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const shiftDays = (isoDate: string, delta: number) =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);

type Line = { date: string; kind: string; documentId: string; number: string | null; debitCentimes: number; creditCentimes: number; balanceCentimes: number };
type Statement = { openingCentimes: number; closingCentimes: number; lines: Line[] };

/** A company whose customer is a public entity (75 % VAT RAS on listed services, CGI 2026). */
async function company(name: string): Promise<InvoicingCo> {
  const c = await seedInvoicing(t, name, { live: true });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await data('fiscal.set_customer', tok(c, 'owner'), { id: c.p.customer, kind: 'PUBLIC_ENTITY', publicProcurement: true, turnoverCentimes: null });
  return c;
}

/** A posted invoice of `ht` HT + 20 % VAT; listed service (RAS) unless `goods`. Checked when the company asks for it. */
async function invoice(c: InvoicingCo, ht: number, date: string, goods = false): Promise<string> {
  const ventes = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    invoiceDate: date,
    lines: [{ description: goods ? 'Fournitures' : 'Prestation de conseil', qty: 1, unitPriceCentimes: ht, vatRateBp: 2000 }],
  });
  if (!goods) await data('fiscal.set_sale_operation', ventes, { id, operation: 'LISTED_SERVICE' });
  const first = await op('invoices.post', ventes, { invoiceId: id });
  if (first.status !== 200) {
    expect(first.body.code).toBe('check_required');
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
    await data('invoices.post', ventes, { invoiceId: id });
  }
  return id;
}

type Alloc = { documentId: string; amountCentimes: number; fiscal?: { grossCentimes: number; certificateRef: string } };
async function pay(c: InvoicingCo, amountCentimes: number, paidOn: string, allocations: Alloc[], method = 'transfer'): Promise<string> {
  const extra = method === 'cheque' ? { instrument: { instrumentNumber: '0042117', bankName: 'Banque Test' } } : {};
  const { id } = await data<{ id: string }>('payments.record', tok(c, 'finance'), {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    method,
    amountCentimes,
    paidOn,
    allocations,
    ...extra,
  });
  return id;
}

const statement = (c: InvoicingCo, from: string, to: string) =>
  data<Statement>('customers.statement', tok(c, 'finance'), { customerId: c.p.customer, from, to });
const rows = (s: Statement) => s.lines.map((l) => [l.kind, l.number, l.debitCentimes, l.creditCentimes, l.balanceCentimes]);

beforeAll(async () => {
  t = await createTestDb();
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

describe('#95 Relevé client and CGI 2026 RAS', () => {
  it('the issue: 120 000 DH TTC, 15 000 DH RAS (75 % of the VAT), 105 000 DH cash with certificate -> closes at 0 with a ras line', async () => {
    const c = await company('Conseil RAS Issue (test)');
    const finance = tok(c, 'finance');
    const day = shiftDays(today, -3);
    // 100 000,00 DH HT + 20 000,00 DH VAT = 120 000,00 DH TTC (centimes)
    const inv = await invoice(c, 10_000_000, day);
    const paymentId = await pay(c, 10_500_000, day, [
      { documentId: inv, amountCentimes: 10_500_000, fiscal: { grossCentimes: 12_000_000, certificateRef: 'RAS-2026-01' } },
    ]);

    expect(await data('invoices.get', finance, { invoiceId: inv })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const aging = await data<{ partnerId: string }[]>('receivables.aging', finance, { asOf: today });
    expect(aging.filter((r) => r.partnerId === c.p.customer)).toEqual([]);
    expect(await data('customers.exposure', finance, { customerId: c.p.customer })).toMatchObject({ invoicesOpenCentimes: 0 });

    const s = await statement(c, day, today);
    expect(s.openingCentimes).toBe(0);
    expect(s.closingCentimes).toBe(0);
    expect(rows(s)).toEqual([
      ['invoice', expect.any(String), 12_000_000, 0, 12_000_000],
      ['payment', expect.any(String), 0, 10_500_000, 1_500_000],
      ['ras', 'RAS-2026-01', 0, 1_500_000, 0],
    ]);
    const ras = s.lines.find((l) => l.kind === 'ras')!;
    expect(ras).toMatchObject({ date: day, documentId: paymentId });

    // Opening balances: the RAS-settled invoice rolls into the opening of a later period at 0, not 15 000 DH;
    // an imported opening invoice keeps its own line and amount.
    await data('customer_open_items.add', tok(c, 'ventes'), {
      clientEventId: randomUUID(),
      customerId: c.p.customer,
      reference: 'OUV-RAS-01',
      amountCentimes: 50_000,
      date: shiftDays(today, -10),
    });
    const later = await statement(c, shiftDays(today, -1), today);
    expect(later.openingCentimes).toBe(50_000);
    expect(later.closingCentimes).toBe(50_000);
    expect(later.lines).toEqual([]);
    const all = await statement(c, shiftDays(today, -10), today);
    expect(rows(all)).toEqual([
      ['opening', 'OUV-RAS-01', 50_000, 0, 50_000],
      ['invoice', expect.any(String), 12_000_000, 0, 12_050_000],
      ['payment', expect.any(String), 0, 10_500_000, 1_550_000],
      ['ras', 'RAS-2026-01', 0, 1_500_000, 50_000],
    ]);
  });

  it('partial payments: each installment adds its own RAS line; the balance follows invoices.get after each one', async () => {
    const c = await company('Conseil RAS Partiel (test)');
    const finance = tok(c, 'finance');
    const d1 = shiftDays(today, -5);
    const d2 = shiftDays(today, -2);
    const inv = await invoice(c, 10_000_000, d1);
    await pay(c, 5_250_000, d1, [{ documentId: inv, amountCentimes: 5_250_000, fiscal: { grossCentimes: 6_000_000, certificateRef: 'RAS-P1' } }]);
    const half = await statement(c, d1, today);
    expect(half.closingCentimes).toBe(6_000_000);
    expect(await data('invoices.get', finance, { invoiceId: inv })).toMatchObject({ openCentimes: half.closingCentimes });

    await pay(c, 5_250_000, d2, [{ documentId: inv, amountCentimes: 5_250_000, fiscal: { grossCentimes: 6_000_000, certificateRef: 'RAS-P2' } }]);
    const s = await statement(c, d1, today);
    expect(s.closingCentimes).toBe(0);
    expect(await data('invoices.get', finance, { invoiceId: inv })).toMatchObject({ openCentimes: 0 });
    expect(rows(s)).toEqual([
      ['invoice', expect.any(String), 12_000_000, 0, 12_000_000],
      ['payment', expect.any(String), 0, 5_250_000, 6_750_000],
      ['ras', 'RAS-P1', 0, 750_000, 6_000_000],
      ['payment', expect.any(String), 0, 5_250_000, 750_000],
      ['ras', 'RAS-P2', 0, 750_000, 0],
    ]);
    // A period starting between the two installments opens at the open amount after the first one.
    const second = await statement(c, d2, today);
    expect(second.openingCentimes).toBe(6_000_000);
    expect(second.lines.map((l) => l.kind)).toEqual(['payment', 'ras']);
  });

  it('several invoices on one payment: one RAS line per allocation with its own certificate; a goods invoice adds none', async () => {
    const c = await company('Conseil RAS Multi (test)');
    const finance = tok(c, 'finance');
    const day = shiftDays(today, -4);
    const a = await invoice(c, 10_000_000, day); // 120 000 DH TTC, RAS 15 000 DH
    const b = await invoice(c, 5_000_000, day); // 60 000 DH TTC, RAS 7 500 DH
    const g = await invoice(c, 100_000, day, true); // 1 200 DH TTC goods, no RAS
    await pay(c, 10_500_000 + 5_250_000 + 120_000, day, [
      { documentId: a, amountCentimes: 10_500_000, fiscal: { grossCentimes: 12_000_000, certificateRef: 'RAS-A' } },
      { documentId: b, amountCentimes: 5_250_000, fiscal: { grossCentimes: 6_000_000, certificateRef: 'RAS-B' } },
      { documentId: g, amountCentimes: 120_000 },
    ]);
    const s = await statement(c, day, today);
    expect(s.closingCentimes).toBe(0);
    expect(s.lines.map((l) => l.kind)).toEqual(['invoice', 'invoice', 'invoice', 'payment', 'ras', 'ras']);
    const ras = s.lines.filter((l) => l.kind === 'ras').map((l) => [l.number, l.creditCentimes]);
    expect(ras.sort()).toEqual([['RAS-A', 1_500_000], ['RAS-B', 750_000]]);
    expect(s.lines.at(-1)!.balanceCentimes).toBe(0);
    for (const id of [a, b, g]) expect(await data('invoices.get', finance, { invoiceId: id })).toMatchObject({ openCentimes: 0 });
  });

  it('a bounced cheque gives back its cash and its RAS: the statement goes back to the invoice amount, like the aging', async () => {
    const c = await company('Conseil RAS Rejet (test)');
    const finance = tok(c, 'finance');
    const day = shiftDays(today, -6);
    const inv = await invoice(c, 10_000_000, day);
    const paymentId = await pay(c, 10_500_000, day, [
      { documentId: inv, amountCentimes: 10_500_000, fiscal: { grossCentimes: 12_000_000, certificateRef: 'RAS-CHQ' } },
    ], 'cheque');
    expect((await statement(c, day, today)).closingCentimes).toBe(0);
    const bounceDay = shiftDays(today, -1);
    await data('payments.set_status', finance, { clientEventId: randomUUID(), paymentId, status: 'bounced', statusOn: bounceDay });

    const s = await statement(c, day, today);
    expect(s.closingCentimes).toBe(12_000_000);
    expect(await data('invoices.get', finance, { invoiceId: inv })).toMatchObject({ openCentimes: 12_000_000 });
    const aging = await data<{ partnerId: string; totalOpenCentimes: number }[]>('receivables.aging', finance, { asOf: today });
    expect(aging.find((r) => r.partnerId === c.p.customer)).toMatchObject({ totalOpenCentimes: 12_000_000 });
    expect(s.lines.map((l) => [l.date, l.kind, l.number, l.debitCentimes, l.creditCentimes, l.balanceCentimes])).toEqual([
      [day, 'invoice', expect.any(String), 12_000_000, 0, 12_000_000],
      [day, 'payment', expect.any(String), 0, 10_500_000, 1_500_000],
      [day, 'ras', 'RAS-CHQ', 0, 1_500_000, 0],
      [bounceDay, 'payment_bounced', expect.any(String), 10_500_000, 0, 10_500_000],
      [bounceDay, 'ras_reversed', 'RAS-CHQ', 1_500_000, 0, 12_000_000],
    ]);
    // Before the bounce day the statement still closes at 0 (history is not rewritten).
    expect((await statement(c, day, shiftDays(bounceDay, -1))).closingCentimes).toBe(0);
  });

  it('a RAS without a certificate reference has a null number; the export says "Retenue à la source (certificat à recevoir)"', async () => {
    const c = await company('Conseil RAS Sans Certificat (test)');
    const day = shiftDays(today, -2);
    const first = await invoice(c, 10_000_000, day);
    const second = await invoice(c, 10_000_000, day);
    await pay(c, 10_500_000, day, [{ documentId: first, amountCentimes: 10_500_000, fiscal: { grossCentimes: 12_000_000, certificateRef: 'RAS-D1' } }]);
    const pending = await pay(c, 10_500_000, day, [
      { documentId: second, amountCentimes: 10_500_000, fiscal: { grossCentimes: 12_000_000, certificateRef: 'A-RETIRER' } },
    ]);
    // Today the server refuses a RAS without a certificate (ras_certificate_required); older or imported rows may
    // still lack one. Simulate such a row by removing the reference, bypassing the immutability triggers.
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE payment_allocations SET fiscal_evidence = fiscal_evidence - 'certificate_ref' WHERE payment_id = $1`, [pending]);
    });

    const s = await statement(c, day, today);
    expect(s.closingCentimes).toBe(0);
    const ras = s.lines.filter((l) => l.kind === 'ras');
    expect(ras.map((l) => [l.documentId === pending, l.number, l.creditCentimes]).sort()).toEqual([
      [false, 'RAS-D1', 1_500_000],
      [true, null, 1_500_000],
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/v1/export/report',
      headers: bearer(tok(c, 'owner')),
      payload: { report: 'customer_statement', params: { customerId: c.p.customer, from: day, to: today }, format: 'xlsx', lang: 'fr' },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const sheet = await readSheet(res.rawPayload);
    const cells = sheet.flat().map(String);
    expect(cells).toContain('Retenue à la source (certificat RAS-D1)');
    expect(cells).toContain('Retenue à la source (certificat à recevoir)');
    // Last row: the closing balance 0 (in dirhams), like the screen.
    expect(sheet.at(-1)?.at(-1)).toBe(0);
  });
});
