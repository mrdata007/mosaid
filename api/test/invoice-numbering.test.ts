// 2026-12-22 (first invoice number, MONEY - Fable review): company.invoice_numbering, the read behind
// company.set_invoice_start_number (1162). A company coming from other software imported FA-2026-0450 and nothing on
// screen said that its first invoice here would be FA-2026-0001. Proves:
//   - the next number, the highest imported number of the year, and whether the first number can still be chosen;
//   - a year written last ("0450/2026", "0450/26") or stuck in front ("FA20260450") is not taken for the number;
//   - a role without numbering.view gets no next number (null, never a false 1); no sales.view -> forbidden_role;
//   - it writes nothing, never sees another company, and the owner-only rule of the write is unchanged.
// Fictitious mock companies only (never touches real company data).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (co: InvoicingCo, role: Role) => {
  const k = `${co.co.companyId}.${role}`;
  contexts.set(k, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false });
  return k;
};

interface Numbering {
  year: number;
  started: boolean;
  nextNumber: number | null;
  highestImported: { ref: string; number: number } | null;
}

async function raw(name: string, token: string, payload: object = {}): Promise<{ status: number; body: { data?: unknown; code?: string } }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() };
}
async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await raw(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const numbering = (co: InvoicingCo, role: Role, payload: object = {}) => op<Numbering>('company.invoice_numbering', tok(co, role), payload);

/** One unpaid invoice brought from the earlier software. */
const imported = (co: InvoicingCo, reference: string, date: string) =>
  op('customer_open_items.add', tok(co, 'owner'), { clientEventId: randomUUID(), customerId: co.p.customer, reference, amountCentimes: 120_000, date, dueDate: null });

const counters = (co: InvoicingCo) =>
  t.asAdmin((q) => q<{ doc_type: string; year: number; last_number: number }>('SELECT doc_type, year, last_number FROM public.document_counters WHERE company_id = $1 ORDER BY 1, 2', [co.co.companyId]));

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({}), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('company.invoice_numbering', () => {
  it('follows a company from its import to its first invoice', async () => {
    const co = await seedInvoicing(t, 'Reprise numerotation');
    const thisYear = await t.asAdmin(async (q) => Number((await q<{ y: number }>('SELECT extract(year FROM app.today())::int AS y'))[0]!.y));

    // nothing imported, nothing set: the first invoice would be number 1, and it can still be chosen
    expect(await numbering(co, 'owner')).toEqual({ year: thisYear, started: false, nextNumber: 1, highestImported: null });

    await imported(co, 'FA-2025-0450', '2025-05-31');
    await imported(co, 'FA-2025-0447', '2025-06-10');
    await imported(co, 'FA-2024-0912', '2024-12-20');
    await imported(co, 'SOLDE CLIENT', '2025-01-15');
    expect(await numbering(co, 'owner', { year: 2025 })).toEqual({ year: 2025, started: false, nextNumber: 1, highestImported: { ref: 'FA-2025-0450', number: 450 } });
    // each year has its own series
    expect(await numbering(co, 'owner', { year: 2024 })).toMatchObject({ nextNumber: 1, highestImported: { ref: 'FA-2024-0912', number: 912 } });
    expect(await numbering(co, 'owner', { year: 2023 })).toMatchObject({ nextNumber: 1, highestImported: null });
    // a read: it created no counter
    expect(await counters(co)).toEqual([]);

    await op('company.set_invoice_start_number', tok(co, 'owner'), { year: 2025, nextNumber: 451 });
    expect(await numbering(co, 'owner', { year: 2025 })).toMatchObject({ started: false, nextNumber: 451 });

    const { id } = await op<{ id: string }>('invoices.create', tok(co, 'owner'), {
      clientEventId: randomUUID(),
      customerId: co.p.customer,
      invoiceDate: '2025-07-01',
      lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 100_000, vatRateBp: 2000 }],
    });
    // a draft has no number yet: the first number can still change
    expect(await numbering(co, 'owner', { year: 2025 })).toMatchObject({ started: false, nextNumber: 451 });
    await approveInvoiceText(t, co, id);
    expect(await op('invoices.post', tok(co, 'owner'), { invoiceId: id })).toEqual({ number: 451 });

    // the first confirmed invoice fixes it for every year, as the write says too
    expect(await numbering(co, 'owner', { year: 2025 })).toMatchObject({ started: true, nextNumber: 452 });
    expect(await numbering(co, 'owner')).toMatchObject({ started: true });
    expect(await raw('company.set_invoice_start_number', tok(co, 'owner'), { year: 2025, nextNumber: 900 })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
  });

  it.each([
    ['0450/2025', 450],
    ['0450/25', 450],
    ['FA 0450-2025', 450],
    ['FA20250450', 450],
    ['ODOO/2025/0450', 450],
    ['FA-25-0450', 450],
    ['450', 450],
    // number 25 of 2025, and number 2025 of a series that writes the year first
    ['FA-2025-25', 25],
    ['FA-25-2025', 2025],
    ['2025', 2025],
  ])('reads the number in %s', async (ref, number) => {
    const co = await seedInvoicing(t, `Ref ${ref}`);
    await imported(co, ref, '2025-03-31');
    expect((await numbering(co, 'owner', { year: 2025 })).highestImported).toEqual({ ref, number });
  });

  it('ignores a reference without a number at the end, or too long to be one', async () => {
    const co = await seedInvoicing(t, 'Refs sans numero');
    await imported(co, 'FACTURE A', '2025-03-31');
    await imported(co, 'FA-1234567890123', '2025-03-31');
    await imported(co, 'FA-0000', '2025-03-31');
    expect((await numbering(co, 'owner', { year: 2025 })).highestImported).toBeNull();
  });

  it('a seller sees the imported number but not the counter; no sales.view -> refused; other companies never', async () => {
    const co = await seedInvoicing(t, 'Roles numerotation');
    const other = await seedInvoicing(t, 'Autre societe numerotation');
    await imported(co, 'FA-2025-0450', '2025-05-31');
    await imported(other, 'FA-2025-0999', '2025-05-31');
    await op('company.set_invoice_start_number', tok(co, 'owner'), { year: 2025, nextNumber: 451 });

    expect(await numbering(co, 'ventes', { year: 2025 })).toEqual({ year: 2025, started: false, nextNumber: null, highestImported: { ref: 'FA-2025-0450', number: 450 } });
    expect(await numbering(other, 'owner', { year: 2025 })).toEqual({ year: 2025, started: false, nextNumber: 1, highestImported: { ref: 'FA-2025-0999', number: 999 } });
    for (const role of ['production', 'worker'] as const) {
      expect(await raw('company.invoice_numbering', tok(co, role), { year: 2025 }), role).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    }
    // the write stays the owner's
    expect(await raw('company.set_invoice_start_number', tok(co, 'ventes'), { year: 2025, nextNumber: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await counters(co)).toEqual([{ doc_type: 'sales_invoice', year: 2025, last_number: 450 }]);
  });
});
