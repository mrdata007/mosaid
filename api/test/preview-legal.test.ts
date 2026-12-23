// 1591 (S5): company.preview_legal through the API, matching PDF documents.legal / partyOf() in FR & AR.
import { randomUUID } from 'node:crypto';
import { partyOf } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type Session, type SessionResolver } from '../src/executor.js';
import { INTERNAL_REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let postedInvoiceId = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};

type LegalOut = {
  companyName: string;
  seller: Record<string, string | null> | null;
  partner: Record<string, string | null> | null;
};

async function postOp<T = LegalOut>(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
}

const call = (token: string, payload: object) => postOp<LegalOut>('company.preview_legal', token, payload);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Preview Co A');
  B = await seedInvoicing(t, 'Preview Co B');
  await t.asAdmin(async (q) => {
    await q(
      `UPDATE public.company_legal_details
          SET legal_name = 'Atlas Négoce SARL', legal_form = 'SARL',
              trade_register = '98765', trade_register_city = 'Casablanca',
              phone = '+212522001122', email = 'contact@atlas.ma'
        WHERE company_id = $1`,
      [A.co.companyId],
    );
    await q(
      `UPDATE public.customers
          SET legal_name = 'Client Atlas SA', tax_id = '87654321',
              trade_register = '54321', trade_register_city = 'Tanger',
              professional_tax = '44556677', phone = '+212539001122'
        WHERE id = $1`,
      [A.p.customer],
    );
  });

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  // Create and post an invoice to freeze seller_legal / buyer_legal snapshots (capital_text, tax_id, trade_register, ...).
  const created = await postOp<{ id: string }>('invoices.create', tok(A, 'office'), {
    clientEventId: randomUUID(),
    customerId: A.p.customer,
    lines: [{ description: 'Chaise chêne', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }],
  });
  expect(created.status).toBe(200);
  postedInvoiceId = created.body.data!.id;
  await approveInvoiceText(t, A, postedInvoiceId);
  const posted = await postOp('invoices.post', tok(A, 'office'), { invoiceId: postedInvoiceId });
  expect(posted.status).toBe(200);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('company.preview_legal (1591)', () => {
  it('draft quote with no customer still returns seller legal letterhead', async () => {
    const res = await call(tok(A, 'ventes'), { kind: 'sale', partnerId: null, invoiceId: null });
    expect(res.status).toBe(200);
    expect(res.body.data?.partner).toBeNull();
    expect(res.body.data?.seller).toMatchObject({
      legalName: 'Atlas Négoce SARL',
      legalForm: 'SARL',
      capital: '100 000 DH',
      if: 'IF-TEST',
      rc: '98765',
      tradeRegisterCity: 'Casablanca',
      patente: 'TP-TEST',
      cnss: 'CNSS-TEST',
    });
  });

  it('posted invoice returns frozen snapshot fields matching documents.legal / partyOf() in FR and AR', async () => {
    // Mutate live seller after posting: posted invoice preview must still show the frozen snapshot.
    await t.asAdmin((q) => q(`UPDATE public.company_legal_details SET capital_text = '999 999 DH' WHERE company_id = $1`, [A.co.companyId]));
    try {
      const res = await call(tok(A, 'ventes'), { kind: 'sale', partnerId: A.p.customer, invoiceId: postedInvoiceId });
      expect(res.status).toBe(200);
      const preview = res.body.data!;
      expect(preview.seller?.capital).toBe('100 000 DH');
      expect(preview.seller?.if).toBe('IF-TEST');
      expect(preview.seller?.rc).toBe('98765');
      expect(preview.seller?.patente).toBe('TP-TEST');
      expect(preview.seller?.cnss).toBe('CNSS-TEST');
      expect(preview.partner?.if).toBe('87654321');

      const exec = { pool, sessions, now: () => new Date() };
      const docLegal = (await runOp(exec, INTERNAL_REGISTRY.get('documents.legal')!, tok(A, 'ventes'), {
        customerId: A.p.customer,
        invoiceId: postedInvoiceId,
      })) as { companyName: string; sellerSnapshot: Record<string, unknown> | null; buyerSnapshot: Record<string, unknown> | null };

      const s = preview.seller!;
      const previewSellerRaw = {
        legal_name: s.legalName,
        legal_form: s.legalForm,
        capital: s.capital,
        ice: s.ice,
        if: s.if,
        rc: s.rc,
        trade_register_city: s.tradeRegisterCity,
        patente: s.patente,
        cnss: s.cnss,
        address: s.address,
        city: s.city,
        phone: s.phone,
        email: s.email,
      };
      for (const lang of ['fr', 'ar'] as const) {
        expect(partyOf(previewSellerRaw, preview.companyName, lang)).toEqual(
          partyOf(docLegal.sellerSnapshot, docLegal.companyName, lang),
        );
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE public.company_legal_details SET capital_text = '100 000 DH' WHERE company_id = $1`, [A.co.companyId]));
    }
  });

  it('enforces permissions and cross-company isolation', async () => {
    // worker has neither sales.view nor purchases.view
    expect((await call(tok(A, 'worker'), { kind: 'sale', partnerId: null, invoiceId: null })).status).toBe(403);
    // achats (purchases.view, no sales.view) cannot request a sale customer/invoice, but can read its own purchase supplier
    expect((await call(tok(A, 'achats'), { kind: 'sale', partnerId: A.p.customer, invoiceId: null })).status).toBe(403);
    expect((await call(tok(A, 'achats'), { kind: 'sale', partnerId: null, invoiceId: postedInvoiceId })).status).toBe(403);
    const poRes = await call(tok(A, 'achats'), { kind: 'purchase', partnerId: A.p.supplier, invoiceId: null });
    expect(poRes.status).toBe(200);
    expect(poRes.body.data?.partner).not.toBeNull();
    // ventes (sales.view, no purchases.view) cannot request a purchase supplier
    expect((await call(tok(A, 'ventes'), { kind: 'purchase', partnerId: A.p.supplier, invoiceId: null })).status).toBe(403);
    // Company B cannot read Company A's customer or invoice
    const cross = await call(tok(B, 'ventes'), { kind: 'sale', partnerId: A.p.customer, invoiceId: postedInvoiceId });
    expect(cross.status).toBe(200);
    expect(cross.body.data?.partner).toBeNull();
    expect(cross.body.data?.seller?.legalName).not.toBe('Atlas Négoce SARL');
  });
});
