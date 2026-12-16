// GET /v1/invoices/:id/ubl on credit notes (lead question, PR claude/ubl-download): a posted credit note exports as a
// UBL 2.1 CreditNote (381, BillingReference to the corrected invoice); a draft one is refused (einvoice_not_posted).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let month = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh: true });
  return k;
};
const data = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
};

/** Order (accepted quote) of `qty` oil bottles at 81,00 TTC 10 %, delivered, invoiced and posted -> invoice id. */
async function invoicedOrder(qty: number): Promise<{ inv: string; orderId: string }> {
  const owner = tok(L, 'owner');
  const { id } = await data<{ id: string }>('quotes.create', owner, {
    customerId: L.p.customer,
    lines: [{ itemId: L.cat.wood, qty, unitPriceCentimes: 8100, vatRateBp: 1000 }],
  });
  await data('quotes.send', owner, { quoteId: id });
  const orderId = (await data<{ orderId: string }>('quotes.accept', owner, { quoteId: id })).orderId;
  const { id: dn } = await data<{ id: string }>('deliveries.create', owner, {
    customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty }], salesOrderId: orderId, locationId: L.cat.warehouse,
  });
  await data('deliveries.post', owner, { deliveryNoteId: dn });
  const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', owner, { clientEventId: randomUUID(), deliveryNoteIds: [dn] });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId: inv });
  await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
  await data('invoices.post', owner, { invoiceId: inv });
  return { inv, orderId };
}
async function postedCredit(inv: string, qty: number, returnTo?: 'stock' | 'damaged'): Promise<string> {
  const owner = tok(L, 'owner');
  const line = (await data<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv })).lines[0]!.lineId;
  const { id } = await data<{ id: string }>('credit_notes.create', owner, {
    clientEventId: randomUUID(),
    invoiceId: inv,
    lines: [{ invoiceLineId: line, qty, ...(returnTo ? { returnTo } : {}) }],
    date: null,
  });
  await data('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  await t.db.exec(await (await import('node:fs/promises')).readFile(new URL('../../db/test/fixtures/credit-metering.sql', import.meta.url), 'utf8')); // LOCAL_CREDITS_FIXTURE
  L = await seedInvoicing(t, 'Epicerie Accueil', { live: true });
  await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [L.co.companyId]));
  await t.asUser(L.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]);
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.cat.wood, invoice_policy: 'delivery' })]);
  });
  month = (await t.asUser(L.as('owner'), (q) => q<{ m: string }>(`SELECT to_char(app.today(), 'YYYY-MM') AS m`)))[0]!.m;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});


const ubl = (id: string) => app.inject({ method: 'GET', url: `/v1/invoices/${id}/ubl`, headers: bearer(tok(L, 'owner')) });

describe('UBL export of credit notes', () => {
  it('posted credit note: 200, CreditNote root, type code 381, BillingReference to the original invoice number', async () => {
    const { inv } = await invoicedOrder(2);
    const original = await data<{ displayNumber: string }>('invoices.get', tok(L, 'owner'), { invoiceId: inv });
    const cn = await postedCredit(inv, 1, 'stock');
    const res = await ubl(cn);
    expect(res.statusCode, res.body).toBe(200);
    const xml = res.body;
    expect(xml).toMatch(/<CreditNote[ >]/);
    expect(xml).toContain('urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2');
    expect(xml).toMatch(/<cbc:CreditNoteTypeCode[^>]*>381</);
    expect(xml).toMatch(/<cac:BillingReference>[\s\S]*<cbc:ID>/);
    expect(xml).toContain(original.displayNumber);
  });

  it('draft credit note: 422 einvoice_not_posted', async () => {
    const { inv } = await invoicedOrder(1);
    const owner = tok(L, 'owner');
    const line = (await data<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv })).lines[0]!.lineId;
    const { id } = await data<{ id: string }>('credit_notes.create', owner, { clientEventId: randomUUID(), invoiceId: inv, lines: [{ invoiceLineId: line, qty: 1 }], date: null });
    const res = await ubl(id);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ code: 'einvoice_not_posted' });
  });
});

it('manual invoice posting and UBL export still work with exhausted AI credits', async () => {
  await t.asAdmin(q => q('SELECT app.admin_set_ai_budget($1,0)', [L.co.companyId]));
  try {
    const balance = () => data<{ throttleState: string; usedCredits: number }>('ai.credits_status', tok(L, 'owner'));
    const before = await balance();
    expect(before.throttleState).toBe('exhausted');
    const { inv } = await invoicedOrder(1);
    const xml = await ubl(inv);
    expect(xml.statusCode).toBe(200);
    expect(xml.body).toContain('<Invoice');
    expect((await balance()).usedCredits).toBe(before.usedCredits);
  } finally {
    await t.asAdmin(q => q('SELECT app.admin_set_ai_budget($1,NULL)', [L.co.companyId]));
  }
});
