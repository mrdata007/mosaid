// Gate 2 (migration 1162, MONEY - Fable review): company.set_invoice_start_number / app.set_invoice_start_number.
// Proves:
//   - Setting next invoice number to N for a year -> preview (invoices.next_number) shows N and the first posted
//     invoice in that year gets exact number N (second gets N+1, gap-free).
//   - Warns (non-blocking `warning.code === 'below_opening_reference'`) when requested nextNumber <= imported Odoo
//     opening reference sequence in that year, and returns `warning: null` once above it.
//   - Editable / resettable to 1 before any numbered invoice of that kind exists.
//   - Imported Odoo opening items (kind = 'opening') never block setting the start number.
//   - Cross-year lock: permanently locked (409 already_decided) for ALL years once ANY numbered invoice of that kind
//     is posted (e.g. posting in 2025 locks 2026 too); credit_note series stays independent until its first posting.
//   - Respects custom company invoice_number_format; owner-only (403 forbidden_role) with PIN (401); audited.
// Fictitious mock companies only (never touches real company data).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let inv: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'> & { withPin: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const { withPin, ...rest } = c;
  return { ...rest, pinVerifiedAt: withPin ? new Date() : null };
};

const tok = (co: InvoicingCo, role: Role, withPin = true) => {
  const k = `${co.co.companyId}.${role}.${withPin ? 'pin' : 'nopin'}`;
  contexts.set(k, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false, withPin });
  return k;
};

async function raw(name: string, token: string, payload: object = {}): Promise<{ status: number; body: { data?: unknown; code?: string } }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() };
}

async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await raw(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

async function counterOf(companyId: string, docType: string, year: number): Promise<number | null> {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>(`SELECT last_number AS n FROM public.document_counters WHERE company_id = $1 AND doc_type = $2 AND year = $3`, [
      companyId,
      docType,
      year,
    ]),
  );
  return rows[0]?.n ?? null;
}

beforeAll(async () => {
  t = await createTestDb();
  inv = await seedInvoicing(t, 'Gate2 Numbering Mock');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({}), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Gate 2: company.set_invoice_start_number (1162)', () => {
  it('enforces owner-only (403) and fresh PIN (401) and rejects invalid SQL arguments', async () => {
    expect(await raw('company.set_invoice_start_number', tok(inv, 'office'), { year: 2025, nextNumber: 413 })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await raw('company.set_invoice_start_number', tok(inv, 'ventes'), { year: 2025, nextNumber: 413 })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await raw('company.set_invoice_start_number', tok(inv, 'owner', false), { year: 2025, nextNumber: 413 })).toMatchObject({
      status: 401,
    });
    expect(await raw('company.set_invoice_start_number', tok(inv, 'owner'), { year: 2025, nextNumber: 0 })).toMatchObject({
      status: 400,
    });
    expect(await raw('company.set_invoice_start_number', tok(inv, 'owner'), { year: 1999, nextNumber: 1 })).toMatchObject({
      status: 400,
    });
    // Direct SQL checks (permission + invalid kind 'opening')
    await expect(t.asUser(inv.as('office'), (q) => q(`SELECT app.set_invoice_start_number(2025, 413, 'invoice')`))).rejects.toThrow(
      'forbidden_role',
    );
    await expect(t.asUser(inv.as('owner'), (q) => q(`SELECT app.set_invoice_start_number(2025, 413, 'opening')`))).rejects.toThrow(
      'invalid_event',
    );
  });

  it('set next invoice number to N=413 -> preview shows FA-2025-0413, created+posted invoice gets 413, next gets 414, then year is locked', async () => {
    const owner = tok(inv, 'owner');

    // Imported Odoo opening items (kind = 'opening') must NOT block setting the starting number
    await op('customer_open_items.add', owner, {
      clientEventId: randomUUID(),
      customerId: inv.p.customer,
      reference: 'ODOO/2025/0412',
      amountCentimes: 50000,
      date: '2025-05-31',
      dueDate: '2025-06-30',
    });

    // Can adjust and even reset back to 1 before posting the first invoice of 2025.
    // Above ODOO/2025/0412 -> warning is null.
    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 500 })).toEqual({
      displayNumber: 'FA-2025-0500',
      warning: null,
    });
    expect(await counterOf(inv.co.companyId, 'sales_invoice', 2025)).toBe(499);

    // At or below imported ODOO/2025/0412 -> non-blocking warning returned with suggestedNextNumber 413
    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 412 })).toEqual({
      displayNumber: 'FA-2025-0412',
      warning: {
        code: 'below_opening_reference',
        maxOpeningRef: 'ODOO/2025/0412',
        maxOpeningNumber: 412,
        requestedNextNumber: 412,
        suggestedNextNumber: 413,
      },
    });
    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 1 })).toEqual({
      displayNumber: 'FA-2025-0001',
      warning: {
        code: 'below_opening_reference',
        maxOpeningRef: 'ODOO/2025/0412',
        maxOpeningNumber: 412,
        requestedNextNumber: 1,
        suggestedNextNumber: 413,
      },
    });
    expect(await counterOf(inv.co.companyId, 'sales_invoice', 2025)).toBeNull();

    // Set next invoice number to 413 (continuing after Odoo's last invoice 412) -> warning clears!
    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 413 })).toEqual({
      displayNumber: 'FA-2025-0413',
      warning: null,
    });
    expect(await counterOf(inv.co.companyId, 'sales_invoice', 2025)).toBe(412);

    // Audit log recorded the counter change under the owner
    const audit = await t.asAdmin((q) =>
      q<{ action: string; last_num: string | null }>(
        `SELECT action, new_row ->> 'last_number' AS last_num
           FROM public.audit_log
          WHERE company_id = $1 AND table_name = 'document_counters' AND row_id = 'sales_invoice:2025'
          ORDER BY id DESC LIMIT 1`,
        [inv.co.companyId],
      ),
    );
    expect(audit[0]).toEqual({ action: 'insert', last_num: '412' });

    // Create draft invoice in 2025 -> invoices.next_number previews FA-2025-0413
    const d1 = (
      await op<{ id: string }>('invoices.create', owner, {
        clientEventId: randomUUID(),
        customerId: inv.p.customer,
        invoiceDate: '2025-06-01',
        lines: [{ description: 'Prestation reprise Odoo', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }],
      })
    ).id;
    expect(await op('invoices.next_number', owner, { invoiceId: d1 })).toEqual({ displayNumber: 'FA-2025-0413' });

    // First invoice for customer requires text approval, then post -> gets exact number 413 / FA-2025-0413
    await approveInvoiceText(t, inv, d1);
    const posted1 = await op<{ number: number }>('invoices.post', owner, { invoiceId: d1 });
    expect(posted1).toEqual({ number: 413 });
    const got1 = await op<{ number: number; displayNumber: string; status: string }>('invoices.get', owner, { invoiceId: d1 });
    expect(got1).toMatchObject({ number: 413, displayNumber: 'FA-2025-0413', status: 'posted' });

    // Second posted invoice in 2025 continues seamlessly at 414 / FA-2025-0414
    const d2 = (
      await op<{ id: string }>('invoices.create', owner, {
        clientEventId: randomUUID(),
        customerId: inv.p.customer,
        invoiceDate: '2025-06-02',
        lines: [{ description: 'Deuxieme facture', qty: 1, unitPriceCentimes: 50000, vatRateBp: 2000 }],
      })
    ).id;
    const posted2 = await op<{ number: number }>('invoices.post', owner, { invoiceId: d2 });
    expect(posted2).toEqual({ number: 414 });
    const got2 = await op<{ number: number; displayNumber: string }>('invoices.get', owner, { invoiceId: d2 });
    expect(got2).toMatchObject({ number: 414, displayNumber: 'FA-2025-0414' });
    expect(await op('accounting.invoice_gaps', owner)).toEqual([]);

    // Now sales_invoice series is permanently locked across ALL years -> 409 already_decided (both 2025 AND 2026)
    const lockedSameYear = await raw('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 900 });
    expect(lockedSameYear).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    const lockedNextYear = await raw('company.set_invoice_start_number', owner, { year: 2026, nextNumber: 10 });
    expect(lockedNextYear).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await counterOf(inv.co.companyId, 'sales_invoice', 2025)).toBe(414);
    expect(await counterOf(inv.co.companyId, 'sales_invoice', 2026)).toBeNull();

    // Credit notes have their own independent series ('sales_credit_note'); customer invoice openings don't warn on it
    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 25, kind: 'credit_note' })).toEqual({
      displayNumber: 'AV-2025-0025',
      warning: null,
    });
    const inv1Detail = await op<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: d1 });
    const cn = (
      await op<{ id: string }>('credit_notes.create', owner, {
        clientEventId: randomUUID(),
        invoiceId: d1,
        date: '2025-06-05',
        lines: [{ invoiceLineId: inv1Detail.lines[0]!.lineId, qty: 1 }],
      })
    ).id;
    expect(await op('invoices.next_number', owner, { invoiceId: cn })).toEqual({ displayNumber: 'AV-2025-0025' });
    await op<{ id: string }>('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: cn });
    const gotCn = await op<{ number: number; displayNumber: string }>('invoices.get', owner, { invoiceId: cn });
    expect(gotCn).toMatchObject({ number: 25, displayNumber: 'AV-2025-0025' });

    // Credit note series is now locked across ALL years too (both 2025 AND 2026)
    expect(await raw('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 30, kind: 'credit_note' })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    expect(await raw('company.set_invoice_start_number', owner, { year: 2026, nextNumber: 5, kind: 'credit_note' })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
  });

  it('respects a custom company invoice_number_format', async () => {
    const custom = await seedInvoicing(t, 'Gate2 Custom Format Mock');
    const owner = tok(custom, 'owner');
    // Turn invoicing off temporarily (no posted invoices yet) to change format, then turn back on
    await op('company.set_invoicing_live', owner, { on: false });
    await op('company.set_invoice_number_format', owner, { format: '{kind_prefix}/{year}/{number:00000}' });
    await op('company.set_invoicing_live', owner, { on: true });

    expect(await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 77 })).toEqual({
      displayNumber: 'FA/2025/00077',
      warning: null,
    });

    const d = (
      await op<{ id: string }>('invoices.create', owner, {
        clientEventId: randomUUID(),
        customerId: custom.p.customer,
        invoiceDate: '2025-06-10',
        lines: [{ description: 'Service custom format', qty: 1, unitPriceCentimes: 20000, vatRateBp: 2000 }],
      })
    ).id;
    await approveInvoiceText(t, custom, d);
    expect(await op('invoices.post', owner, { invoiceId: d })).toEqual({ number: 77 });
    expect(await op('invoices.get', owner, { invoiceId: d })).toMatchObject({ number: 77, displayNumber: 'FA/2025/00077' });
  });
});

it('holds restored invoice posting and initial numbering while preserving the draft and counter', async () => {
  const co = await seedInvoicing(t, 'Recovery numbering fixture');
  const owner = tok(co, 'owner');
  await op('company.set_invoice_start_number', owner, { year: 2025, nextNumber: 413 });
  const { id } = await op<{ id: string }>('invoices.create', owner, {
    clientEventId: randomUUID(), customerId: co.p.customer, invoiceDate: '2025-06-01',
    lines: [{ description: 'Recovery fixture', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }],
  });
  await approveInvoiceText(t, co, id);
  await t.db.exec('CREATE SCHEMA numbering_recovery_hold');
  try {
    await expect(t.asUser(co.as('owner'), q => q('DROP SCHEMA numbering_recovery_hold'))).rejects.toThrow();
    expect(await raw('invoices.post', owner, { invoiceId: id }))
      .toMatchObject({ status: 409, body: { code: 'recovery_numbering_hold' } });
    for (const nextNumber of [1, 450]) {
      expect(await raw('company.set_invoice_start_number', owner, { year: 2025, nextNumber }))
        .toMatchObject({ status: 409, body: { code: 'recovery_numbering_hold' } });
    }
    expect(await counterOf(co.co.companyId, 'sales_invoice', 2025)).toBe(412);
    expect(await op('invoices.get', owner, { invoiceId: id })).toMatchObject({ status: 'draft', number: null });
  } finally {
    await t.db.exec('DROP SCHEMA numbering_recovery_hold');
  }
  expect(await op('invoices.post', owner, { invoiceId: id })).toEqual({ number: 413 });
});
