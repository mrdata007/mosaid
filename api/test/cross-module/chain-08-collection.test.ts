// Golden Chain 08: W5-3 Debt collection reminders end-to-end (spec §3.7).
// Extends order-to-cash on the real Fastify API (/v1/op/...) and real test database:
//   1. Post official customer invoice (due 8 days before asOf) + enable collection reminders (zero ledger postings)
//   2. Queue lists customer at 8 days late (step 7 reached) -> prepare structured fields -> verify FR/AR body
//      has zero links & zero penalty wording -> log step 7 share
//   3. Late-payer banner status (customers.late_status) accessible to sales.view-only role (checker) with
//      zero invoice-list leak; creating a new quote for the late customer STILL SUCCEEDS (warns, never blocks!)
//   4. Record & allocate full payment -> ledger stays balanced to 0, zero collection ledger postings
//   5. Advance to 35 days past due -> no step 30 reminder due, late-payer banner gone (green/warn=false),
//      and Relances queue is completely empty.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCollectionReminder } from '@erp/contract';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

const FORBIDDEN_URL_RE = /(https?:\/\/|www\.|\bhttp\b)/i;
const FORBIDDEN_PENALTY_RE = /(p[ée]nalit[ée]|majoration|int[ée]r[êe]t|amende|indemnit[ée]|69-21|غرامة|فوائد|تعويض)/i;

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};
function tok(role: Role): string {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
}

type OpBody = { data?: unknown; code?: string };
async function call(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}
async function op<T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const ev = () => randomUUID();

async function ledgerCount(): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>('SELECT count(*)::int AS n FROM public.ledger_entries WHERE company_id = $1', [C.co.companyId]),
  );
  return rows[0]!.n;
}

async function assertLedgerBalanced(): Promise<void> {
  const rows = await t.asAdmin((q) =>
    q<{ d: string; c: string }>(
      'SELECT coalesce(sum(debit_centimes), 0)::text AS d, coalesce(sum(credit_centimes), 0)::text AS c FROM public.ledger_lines WHERE company_id = $1',
      [C.co.companyId],
    ),
  );
  expect(Number(rows[0]!.d)).toBe(Number(rows[0]!.c));
}

let today = '';
let day8Late = '';
let day35Late = '';
let customerId = '';
let invoiceId = '';
const INVOICE_TTC = 120_000;

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Chaine 08 Relances (societe fictive)', { live: true });
  await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  // the books open in the year of the invoice (38 days ago): in January that is last year
  const year = Number(addDaysIso(today, -38).slice(0, 4));
  day8Late = today;
  day35Late = addDaysIso(today, 27);

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  await op('ledger.activate', tok('owner'), { clientEventId: ev(), booksStart: `${year}-01-01`, recoversVat: true });
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('Chain 08 — W5-3 debt collection reminders (no link, no penalty)', () => {
  it('step 1: enable collection and post customer invoice 8 days past due', async () => {
    const owner = tok('owner');
    const beforeLedger = await ledgerCount();

    await op('collection.settings_set', owner, {
      fields: { enabled: true, mode: 'prepare', steps: [7, 30, 60], attachPdf: true, warnAfterDays: 7 },
    });
    expect(await ledgerCount()).toBe(beforeLedger);

    const cust = await op<{ id: string }>('customers.create', owner, {
      name: 'Client Chaine 08 (fictif)',
      legal: {
        legalName: 'Client Chaine 08 SARL',
        address: '15 Bd Mohammed V',
        city: 'Casablanca',
        ice: '001234567000089',
        paymentTermsDays: 30,
      },
    });
    customerId = cust.id;
    const custChecks = await t.asAdmin((q) =>
      q<{ id: string }>(
        `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2 AND status = 'waiting'`,
        [C.co.companyId, customerId],
      ),
    );
    for (const ch of custChecks) {
      await t.asUser(C.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
    }
    await op('customers.set_mail', owner, {
      customerId,
      email: 'chaine08@example.ma',
      language: 'fr',
      optedOut: false,
    });

    const invDate = addDaysIso(today, -38);
    const dueDate = addDaysIso(today, -8);
    const inv = await op<{ id: string }>('invoices.create', owner, {
      clientEventId: ev(),
      customerId,
      invoiceDate: invDate,
      dueDate,
      lines: [{ description: 'Travaux menuiserie', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }],
    });
    invoiceId = inv.id;

    await op('invoices.request_check', owner, { invoiceId });
    const checks = await t.asAdmin((q) =>
      q<{ id: string }>(
        `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'invoice' AND subject_id = $2 AND status = 'waiting'`,
        [C.co.companyId, invoiceId],
      ),
    );
    for (const ch of checks) {
      await t.asUser(C.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
    }
    await op('invoices.post', owner, { invoiceId });
    await assertLedgerBalanced();
  });

  it('step 2: 8 days late -> queue shows customer, step 7 reminder prepared (no URL/no penalty) & logged', async () => {
    const finance = tok('finance');
    const ledgerBefore = await ledgerCount();

    const queue = await op<
      { customerId: string; totalOpenCentimes: number; onAccountCentimes: number; oldestDaysLate: number; nextStepDays: number | null; lastReminderAt: string | null }[]
    >('collection.queue', finance, {});
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      customerId,
      totalOpenCentimes: INVOICE_TTC,
      onAccountCentimes: 0,
      oldestDaysLate: 8,
      nextStepDays: 7,
      lastReminderAt: null,
    });

    const prepared = await op<{
      companyName: string;
      customerName: string;
      language: 'fr' | 'ar';
      onAccountCentimes: number;
      totalOpenCentimes: number;
      invoices: { invoiceId: string; number: string; invoiceDate: string; dueDate: string; openCentimes: number; daysLate: number; stepDays: number }[];
    }>('collection.prepare', finance, { customerId });

    expect(prepared.totalOpenCentimes).toBe(INVOICE_TTC);
    expect(prepared.onAccountCentimes).toBe(0);
    expect(prepared.invoices).toHaveLength(1);
    expect(prepared.invoices[0]!.stepDays).toBe(7);

    // Verify rendered FR and AR bodies have zero links & zero penalty wording
    for (const language of ['fr', 'ar'] as const) {
      const rendered = renderCollectionReminder({
        companyName: prepared.companyName,
        customerName: prepared.customerName,
        invoices: prepared.invoices,
        language,
      });
      expect(rendered.text).not.toMatch(FORBIDDEN_URL_RE);
      expect(rendered.subject).not.toMatch(FORBIDDEN_URL_RE);
      expect(rendered.text).not.toMatch(FORBIDDEN_PENALTY_RE);
      expect(rendered.subject).not.toMatch(FORBIDDEN_PENALTY_RE);
    }

    const logged = await op<{ id: string }>('collection.log_share', finance, {
      customerId,
      channel: 'share',
      invoiceIds: [invoiceId],
    });
    expect(logged.id).toBeTruthy();

    // Queue now shows lastReminderAt populated; zero ledger postings created by collection
    const queueAfter = await op<{ lastReminderAt: string | null; lastReminderChannel: string | null }[]>('collection.queue', finance, {});
    expect(queueAfter[0]!.lastReminderAt).toBeTruthy();
    expect(queueAfter[0]!.lastReminderChannel).toBe('share');
    expect(await ledgerCount()).toBe(ledgerBefore);
  });

  it('step 3: late-payer banner shows on new quote (sales.view-only checker sees status without invoice list) and NEVER blocks', async () => {
    // sales.view-only role (checker) reads late status — no invoice list leaked
    const status = await op<Record<string, unknown>>('customers.late_status', tok('checker'), { customerId });
    expect(status).toEqual({
      colour: 'orange',
      oldestDaysLate: 8,
      totalLateCentimes: INVOICE_TTC,
      bouncedUnsettled: false,
      warn: true,
      warnAfterDays: 7,
    });
    expect(JSON.stringify(status)).not.toContain(invoiceId);

    // Creating a new quote for this late customer MUST succeed (warning only, never blocks)
    const quote = await op<{ id: string }>('quotes.create', tok('ventes'), {
      customerId,
      validUntil: null,
      projectId: null,
      lines: [{ description: 'Nouvelle commande', qty: 1, unitPriceCentimes: 20_000, vatRateBp: 2000 }],
    });
    expect(quote.id).toBeTruthy();
  });

  it('step 4: payment recorded & allocated -> no step 30 due, banner gone, queue empty', async () => {
    const owner = tok('owner');

    await op<{ id: string }>('payments.record', owner, {
      clientEventId: ev(),
      customerId,
      method: 'transfer',
      amountCentimes: INVOICE_TTC,
      paidOn: day8Late,
      allocations: [{ documentId: invoiceId, amountCentimes: INVOICE_TTC }],
    });
    await assertLedgerBalanced();

    // Switch to auto_email + masterOn and check day 35 past due: NO step 30 reminder is due!
    await op('mail.settings_set', owner, { fields: { masterOn: true } });
    await op('collection.settings_set', owner, { fields: { mode: 'auto_email' } });
    const dueStep30 = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q('SELECT * FROM app.collection_due($1::date) WHERE company_id = $2::uuid', [day35Late, C.co.companyId]);
    });
    expect(dueStep30).toEqual([]);

    // Late-payer banner is gone
    const statusAfter = await op<Record<string, unknown>>('customers.late_status', tok('checker'), {
      customerId,
    });
    expect(statusAfter).toEqual({
      colour: 'green',
      oldestDaysLate: 0,
      totalLateCentimes: 0,
      bouncedUnsettled: false,
      warn: false,
      warnAfterDays: 7,
    });

    // Queue is completely empty
    const queueEmpty = await op<unknown[]>('collection.queue', tok('finance'), {});
    expect(queueEmpty).toEqual([]);
  });
});
