// Golden Chain 12 (W5-7h): Customer Portal end-to-end on real Fastify API + real test DB.
// Extends chain-01 order-to-cash:
//   1. Owner enables customer portal with PIN -> unique portal_code assigned.
//   2. Posted invoice created for Customer A (+ draft invoice for Customer A that must stay invisible)
//      + posted invoice for Customer B.
//   3. Contacts invited for Customer A and Customer B (invite emails sent with portail.mosaid.ma/<portalCode>).
//   4. Client A signs in via email code -> /v1/portal/me & /v1/portal/invoices show ONLY the posted invoice,
//      and open amount matches internal app.receivables_aging to the exact centime!
//   5. Client A downloads the posted invoice PDF (/v1/portal/invoices/:id/pdf -> valid PDF bytes, cached in FileStore).
//   6. Payment recorded & allocated inside Mosaid -> Client A's portal immediately shows "paid",
//      totalOpenCentimes === 0, and /v1/portal/statement balances (closingCentimes === 0) matching internal statement!
//   7. Client B's session sees ONLY Customer B's invoice and ZERO rows/PDFs of Customer A (404 not_found).
//   8. Company sees Client A's sign-in / view / download trace in portal.events_list, and ZERO ledger entries were
//      posted by any portal action.
// Fictitious data only.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { diskStore } from '../../src/files/store.js';
import { recordingMailer } from '../../src/mail/mailer.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

const PORTAL_ORIGIN = 'https://portail.mosaid.ma';
const PORTAL_HDR = { origin: PORTAL_ORIGIN, 'x-mosaid-portal': '1' };

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let portalPool: DbPool;
let filesDir: string;
let mailer: ReturnType<typeof recordingMailer>;
let app: ReturnType<typeof buildServer>;
let today = '';

const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_c, token) => contexts.get(token) ?? null;

function tok(role: Role): string {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, {
    userId: C.co.userIds[role],
    companyId: C.co.companyId,
    deviceId: C.co.deviceId,
    isShop: false,
    pinVerifiedAt: new Date(),
  });
  return k;
}

async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} -> ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}

function cookiePair(setCookie: string | string[] | undefined): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const found = arr.find((c) => c.startsWith('__Host-mo_portal='));
  if (!found) throw new Error('missing __Host-mo_portal cookie');
  return found.split(';')[0]!;
}

async function ledgerCount(): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ n: string }>('SELECT count(*)::text AS n FROM public.ledger_entries WHERE company_id = $1', [C.co.companyId]),
  );
  return Number(rows[0]!.n);
}

let portalCode = '';
let custA = '';
let custB = '';
let invA = '';
let draftA = '';
let invB = '';
let cookieA = '';
let cookieB = '';

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Chaine 12 Portail Client (societe fictive)', { live: true });
  await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t);
  portalPool = poolFor(t);
  filesDir = await mkdtemp(join(tmpdir(), 'mosaid-chain-12-'));
  mailer = recordingMailer(true);

  app = buildServer({
    db: pool,
    portalDb: portalPool,
    config: {
      ...testConfig(),
      cookieSecure: true,
      filesDir,
      portalOrigins: [PORTAL_ORIGIN],
      portalPublicUrl: PORTAL_ORIGIN,
    },
    sessions: mirrorSessions(sessions),
    files: diskStore(filesDir),
    portalMailer: mailer,
    portalMinAuthMs: 0,
  });
});

afterAll(async () => {
  await app.close();
  await rm(filesDir, { recursive: true, force: true });
  await t.db.close();
});

describe('Golden Chain 12: customer portal end to end', () => {
  it('1. owner enables portal with PIN and creates two customers + invoices (posted + draft)', async () => {
    const owner = tok('owner');
    const checker = tok('checker');

    const toggle = await op<{ on: boolean; portalCode: string }>('company.set_customer_portal', owner, { on: true });
    expect(toggle.on).toBe(true);
    portalCode = toggle.portalCode;
    expect(portalCode).toMatch(/^[a-z0-9]{8}$/);

    // Create & approve Customer A and Customer B
    const mkCustomer = async (name: string, ice: string): Promise<string> => {
      const created = await op<{ id: string }>('customers.create', owner, {
        name,
        legal: { isCompany: true, legalName: name, ice, address: '12 Rue Fictive', city: 'Casablanca' },
      });
      const chk = await t.asAdmin((q) =>
        q<{ id: string }>(
          `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_id = $2 AND status = 'waiting' LIMIT 1`,
          [C.co.companyId, created.id],
        ),
      );
      if (chk[0]) await op('checks.decide', checker, { checkId: chk[0]!.id, approve: true, note: 'ok' });
      return created.id;
    };

    custA = await mkCustomer('Client A Fictif SARL', '003344556677881');
    custB = await mkCustomer('Client B Fictif SARL', '003344556677882');

    // Posted invoice for A: 2000 HT + 20% TVA = 2400 TTC (240000 centimes)
    invA = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
          custA,
          JSON.stringify([{ description: 'Lot menuiserie aluminium', qty: 2, unit_price_centimes: 100000, vat_rate_bp: 2000 }]),
          today,
        ]),
      )
    )[0]!.id;
    await approveInvoiceText(t, C, invA);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.post_invoice($1::uuid)', [invA]));

    // Draft invoice for A (must stay invisible in portal)
    draftA = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
          custA,
          JSON.stringify([{ description: 'Brouillon confidentiel', qty: 1, unit_price_centimes: 99000, vat_rate_bp: 2000 }]),
          today,
        ]),
      )
    )[0]!.id;

    // Posted invoice for B: 500 HT + 20% TVA = 600 TTC
    invB = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.create_invoice($1::uuid, $2::jsonb, $3::date, $3::date, NULL)::text AS id`, [
          custB,
          JSON.stringify([{ description: 'Prestation Client B', qty: 1, unit_price_centimes: 50000, vat_rate_bp: 2000 }]),
          today,
        ]),
      )
    )[0]!.id;
    await approveInvoiceText(t, C, invB);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.post_invoice($1::uuid)', [invB]));
  });

  it('2. contacts invited -> Client A signs in -> exact invoice & open amount == aging -> PDF downloads', async () => {
    const owner = tok('owner');
    mailer.sent.length = 0;

    const invContactA = await op<{ emailSent: boolean }>('portal.contacts_invite', owner, {
      customerId: custA,
      name: 'Youssef A',
      email: 'youssef@clienta.ma',
      language: 'fr',
    });
    expect(invContactA.emailSent).toBe(true);
    await op('portal.contacts_invite', owner, {
      customerId: custB,
      name: 'Khadija B',
      email: 'khadija@clientb.ma',
      language: 'ar',
    });
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[0]!.text).toContain(`${PORTAL_ORIGIN}/${portalCode}`);

    const ledgerBeforePortal = await ledgerCount();

    // Sign in Client A via 6-digit email code
    mailer.sent.length = 0;
    const reqA = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HDR,
      payload: { portalCode, email: 'youssef@clienta.ma' },
    });
    expect(reqA.statusCode).toBe(200);
    const codeA = /\b(\d{6})\b/.exec(mailer.sent[0]!.text)![1]!;

    const verA = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/verify-code',
      headers: PORTAL_HDR,
      payload: { portalCode, email: 'youssef@clienta.ma', code: codeA },
    });
    expect(verA.statusCode).toBe(200);
    cookieA = cookiePair(verA.headers['set-cookie']);

    // Check /v1/portal/me open amount matches app.receivables_aging to the centime
    const meA = await app.inject({
      method: 'GET',
      url: '/v1/portal/me',
      headers: { ...PORTAL_HDR, cookie: cookieA },
    });
    expect(meA.statusCode).toBe(200);
    const meData = meA.json().data as { totalOpenCentimes: number; invoicesCount: number };
    const agingA = await t.asUser(C.as('owner'), (q) =>
      q<{ open: string | number }>(
        `SELECT total_open_centimes AS open FROM app.receivables_aging($1::date) WHERE customer_id = $2::uuid`,
        [today, custA],
      ),
    );
    expect(meData.totalOpenCentimes).toBe(240000);
    expect(meData.totalOpenCentimes).toBe(Number(agingA[0]!.open));
    expect(meData.invoicesCount).toBe(1); // draft excluded!

    // Check /v1/portal/invoices lists ONLY invA
    const invListA = await app.inject({
      method: 'GET',
      url: '/v1/portal/invoices',
      headers: { ...PORTAL_HDR, cookie: cookieA },
    });
    expect(invListA.statusCode).toBe(200);
    const items = invListA.json().data.items as { id: string; openCentimes: number; paymentState: string }[];
    expect(items).toHaveLength(1);
    expect(items[0]!.id).toBe(invA);
    expect(items[0]!.openCentimes).toBe(240000);
    expect(items[0]!.paymentState).toBe('not_paid');

    // Draft invoice returns 404
    const draftRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${draftA}`,
      headers: { ...PORTAL_HDR, cookie: cookieA },
    });
    expect(draftRes.statusCode).toBe(404);

    // Download PDF for invA
    const pdfRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invA}/pdf`,
      headers: { cookie: cookieA, origin: PORTAL_ORIGIN },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toBe('application/pdf');
    expect(pdfRes.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Portal reads/downloads wrote ZERO ledger entries!
    expect(await ledgerCount()).toBe(ledgerBeforePortal);
  });

  it('3. payment recorded inside Mosaid -> portal shows paid & statement balances to 0 -> Client B sees nothing of Client A', async () => {
    const owner = tok('owner');

    // Record & allocate full payment (240000 centimes) inside Mosaid
    await op<{ id: string }>('payments.record', owner, {
      clientEventId: randomUUID(),
      customerId: custA,
      method: 'transfer',
      amountCentimes: 240000,
      paidOn: today,
      allocations: [{ documentId: invA, amountCentimes: 240000 }],
    });

    // Client A portal immediately reflects paid status & 0 open balance
    const meAfter = await app.inject({
      method: 'GET',
      url: '/v1/portal/me',
      headers: { ...PORTAL_HDR, cookie: cookieA },
    });
    expect(meAfter.statusCode).toBe(200);
    expect(meAfter.json().data.totalOpenCentimes).toBe(0);

    const invAfter = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invA}`,
      headers: { ...PORTAL_HDR, cookie: cookieA },
    });
    expect(invAfter.statusCode).toBe(200);
    expect(invAfter.json().data.openCentimes).toBe(0);
    expect(invAfter.json().data.paymentState).toBe('paid');

    // Statement balances to 0 and matches internal customers.statement
    const fromDay = `${today.slice(0, 4)}-01-01`;
    const portalStmt = (
      await app.inject({
        method: 'GET',
        url: `/v1/portal/statement?from=${fromDay}&to=${today}`,
        headers: { ...PORTAL_HDR, cookie: cookieA },
      })
    ).json().data as { openingCentimes: number; closingCentimes: number; lines: unknown[] };
    expect(portalStmt.openingCentimes).toBe(0);
    expect(portalStmt.closingCentimes).toBe(0);
    expect(portalStmt.lines.length).toBeGreaterThanOrEqual(2);

    const internalStmt = await op<{ openingCentimes: number; closingCentimes: number; lines: unknown[] }>(
      'customers.statement',
      owner,
      { customerId: custA, from: fromDay, to: today },
    );
    expect(portalStmt.openingCentimes).toBe(internalStmt.openingCentimes);
    expect(portalStmt.closingCentimes).toBe(internalStmt.closingCentimes);
    expect(portalStmt.lines).toEqual(internalStmt.lines);

    // Client B signs in -> sees ONLY invB and ZERO of Client A
    mailer.sent.length = 0;
    await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/request-code',
      headers: PORTAL_HDR,
      payload: { portalCode, email: 'khadija@clientb.ma' },
    });
    const codeB = /\b(\d{6})\b/.exec(mailer.sent[0]!.text)![1]!;
    const verB = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/verify-code',
      headers: PORTAL_HDR,
      payload: { portalCode, email: 'khadija@clientb.ma', code: codeB },
    });
    expect(verB.statusCode).toBe(200);
    cookieB = cookiePair(verB.headers['set-cookie']);

    const listB = await app.inject({
      method: 'GET',
      url: '/v1/portal/invoices',
      headers: { ...PORTAL_HDR, cookie: cookieB },
    });
    expect(listB.json().data.items.map((x: { id: string }) => x.id)).toEqual([invB]);

    // Client B cannot view or download Client A's invoice or PDF
    const stealInv = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invA}`,
      headers: { ...PORTAL_HDR, cookie: cookieB },
    });
    expect(stealInv.statusCode).toBe(404);

    const stealPdf = await app.inject({
      method: 'GET',
      url: `/v1/portal/invoices/${invA}/pdf`,
      headers: { cookie: cookieB, origin: PORTAL_ORIGIN },
    });
    expect(stealPdf.statusCode).toBe(404);

    // Company activity log records Client A's sign_in, views, and PDF download
    const events = await op<{ action: string }[]>('portal.events_list', owner, { customerId: custA });
    const actions = new Set(events.map((e) => e.action));
    expect(actions.has('sign_in')).toBe(true);
    expect(actions.has('view_invoices')).toBe(true);
    expect(actions.has('download_invoice_pdf')).toBe(true);
    expect(actions.has('view_statement')).toBe(true);
  });
});
