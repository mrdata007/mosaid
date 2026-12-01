// #127 (0906): a payment allocated to a document, released by hand (released_on = release day) and allocated again
// counts ONCE on every as-of day: on the first document until the release day, on the new one from that day on.
// Before 0906 the new allocation was dated back to max(payment, document date) like any allocation, so between that
// day and the release day app._aging / app._document_open_rows counted both: total open too low, unallocated < 0.
// Covers receivables (customer) and payables (supplier) aging, document_open, RAS (fiscal gross) allocations, the
// same capacity reused on the document side (a second payment on an invoice freed by a release), and checks the
// aging total = sum of the documents' open amounts and unallocated = payments - net allocated on each day.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { dbTodayAwayFromMidnight, shiftDay } from './fixtures/db-day.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let db: TestDb;
let today = '';
const day = (delta: number) => shiftDay(today, delta);

beforeAll(async () => {
  db = await createTestDb();
  today = await dbTodayAwayFromMidnight(db);
}, 300_000);
// The release day is the database's real day when the release runs. Take the reference day again for every test,
// and never start one in the last minute of the day, so the day cannot roll over in the middle of a test (#127 CI, 00:05 UTC).
beforeEach(async () => {
  today = await dbTodayAwayFromMidnight(db);
});
afterAll(async () => {
  await db?.db.close();
});

type Dir = 'in' | 'out';
const owner = <T extends object>(c: InvoicingCo, sql: string, args: unknown[] = []) => db.asUser(c.as('owner'), (q) => q<T>(sql, args));
const admin = <T extends object>(sql: string, args: unknown[] = []) => db.asAdmin((q) => q<T>(sql, args));

async function company(): Promise<InvoicingCo> {
  const c = await seedInvoicing(db, `Aging #127 ${randomUUID()}`);
  await admin('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await owner(c, "SELECT app.set_company_cost_basis('ht')");
  await admin("UPDATE suppliers SET tax_id = '12233' WHERE id = $1", [c.p.supplier]);
  return c;
}

/** Posted customer invoice: one 20 % service line of `ht` (TTC = 1.2 x ht). */
async function invoice(c: InvoicingCo, ht: number, date: string, operation: string | null = null): Promise<string> {
  const id = await createInvoice(db, c.as('owner'), c.p.customer, [serviceLine(ht, 'Travaux', { vat_rate_bp: 2000 })], date);
  if (operation) await owner(c, "SELECT app.set_cgi_operation('in', $1, $2)", [id, operation]);
  await approveInvoiceText(db, c, id);
  await postInvoice(db, c.as('owner'), id);
  return id;
}

/** Confirmed supplier bill of `gross` TTC including `vat`. */
async function bill(c: InvoicingCo, gross: number, vat: number, date: string, operation = 'GOODS'): Promise<string> {
  const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: date, total_centimes: gross, vat_centimes: vat };
  const lines = [{ description: 'Fourniture', line_total_centimes: gross, vat_centimes: vat, vat_rate_bp: 2000 }];
  const [row] = await owner<{ id: string }>(
    c,
    "SELECT app.propose_supplier_invoice($1, 'scan/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice') AS id",
    [randomUUID(), JSON.stringify(header), JSON.stringify(lines)],
  );
  await owner(c, "SELECT app.set_cgi_operation('out', $1, $2)", [row!.id, operation]);
  await owner(c, 'SELECT app.confirm_supplier_invoice($1)', [row!.id]);
  return row!.id;
}

/** Transfer recorded on `paidOn`, optionally with its allocations ({ document_id, amount_centimes, fiscal }). */
async function pay(c: InvoicingCo, dir: Dir, amount: number, paidOn: string, allocations: object[] = []): Promise<string> {
  const fn = dir === 'out' ? 'record_supplier_payment_once' : 'record_customer_payment_once';
  const [row] = await owner<{ id: string }>(c, `SELECT app.${fn}($1, $2, 'transfer', $3, $4, '{}', NULL, $5::jsonb) AS id`, [
    randomUUID(),
    dir === 'out' ? c.p.supplier : c.p.customer,
    amount,
    paidOn,
    JSON.stringify(allocations),
  ]);
  return row!.id;
}

async function allocate(c: InvoicingCo, dir: Dir, payment: string, doc: string, amount: number, fiscal: object = {}): Promise<string> {
  const [row] = await owner<{ id: string }>(c, 'SELECT app.allocate_payment_once($1, $2, $3, $4, $5, $6::jsonb) AS id', [
    randomUUID(),
    dir,
    payment,
    doc,
    amount,
    JSON.stringify(fiscal),
  ]);
  return row!.id;
}

/** Releases the allocation by hand and returns its stored release day. */
async function release(c: InvoicingCo, dir: Dir, allocation: string): Promise<string> {
  await owner(c, 'SELECT app.release_allocation_once($1, $2, $3)', [randomUUID(), dir, allocation]);
  const [row] = await admin<{ d: string | null }>('SELECT released_on::text AS d FROM payment_allocations WHERE id = $1', [allocation]);
  return row!.d!;
}

/** Stand-in for a release made `days` ago (a manual release day is otherwise always the real day). */
async function backdateRelease(allocation: string, days: number): Promise<void> {
  await db.asAdmin(async (q) => {
    await q('ALTER TABLE public.payment_allocations DISABLE TRIGGER USER');
    await q(
      `UPDATE public.payment_allocations SET released_at = released_at - make_interval(days => $2::int), released_on = released_on - $2::int
        WHERE id = $1`,
      [allocation, days],
    );
    await q('ALTER TABLE public.payment_allocations ENABLE TRIGGER USER');
  });
}

const allocationOf = async (payment: string) =>
  (await admin<{ id: string }>('SELECT id FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [payment]))[0]!.id;

type Aging = { total: number; unallocated: number; credit: number };
async function aging(c: InvoicingCo, dir: Dir, asOf: string): Promise<Aging> {
  const fn = dir === 'in' ? 'receivables_aging' : 'payables_aging';
  const partner = dir === 'in' ? 'customer_id' : 'supplier_id';
  const credit = dir === 'in' ? 'customer_credit_centimes' : 'supplier_credit_centimes';
  const rows = await owner<Aging>(
    c,
    `SELECT total_open_centimes::int AS total, unallocated_centimes::int AS unallocated, ${credit}::int AS credit
       FROM app.${fn}($1) WHERE ${partner} = $2`,
    [asOf, dir === 'in' ? c.p.customer : c.p.supplier],
  );
  return rows[0] ?? { total: 0, unallocated: 0, credit: 0 };
}

/** Open amount (>= 0) per document on asOf, in the order given. */
async function open(c: InvoicingCo, dir: Dir, docs: string[], asOf: string): Promise<number[]> {
  const rows = await owner<{ id: string; open: number }>(
    c,
    'SELECT document_id::text AS id, open_centimes::int AS open FROM app.document_open($1, $2::uuid[], $3)',
    [dir, docs, asOf],
  );
  return docs.map((d) => rows.find((r) => r.id === d)?.open ?? 0);
}

/** The aging total equals the sum of the documents' open amounts that day, and nothing is unallocated below zero. */
async function reconciles(c: InvoicingCo, dir: Dir, docs: string[], asOf: string): Promise<void> {
  const a = await aging(c, dir, asOf);
  const sum = (await open(c, dir, docs, asOf)).reduce((s, x) => s + x, 0);
  expect(a.total, `aging total = sum of open documents on ${asOf}`).toBe(sum);
  expect(a.unallocated, `unallocated never negative on ${asOf}`).toBeGreaterThanOrEqual(0);
}

describe('#127: historical aging counts a released and re-allocated payment once', { timeout: 120_000 }, () => {
  it('customer: the issue scenario (advance 50 000 on FA, released, 40 000 re-allocated on FA)', async () => {
    const c = await company();
    const p = await pay(c, 'in', 50_000, day(-40));
    const fa = await invoice(c, 100_000, day(-30));
    const first = await allocate(c, 'in', p, fa, 50_000);
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 70_000, unallocated: 0 });
    const releasedOn = await release(c, 'in', first);
    expect(releasedOn).toBe(today);
    await allocate(c, 'in', p, fa, 40_000);

    // Before the release day: the first 50 000 allocation only (it was the live one then).
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 70_000, unallocated: 0 });
    expect(await open(c, 'in', [fa], day(-20))).toEqual([70_000]);
    // Before the invoice existed: the whole advance on account.
    expect(await aging(c, 'in', day(-35))).toMatchObject({ total: 0, unallocated: 50_000 });
    // Release day and after: the 40 000 re-allocation only.
    expect(await aging(c, 'in', releasedOn)).toMatchObject({ total: 80_000, unallocated: 10_000 });
    expect(await aging(c, 'in', day(10))).toMatchObject({ total: 80_000, unallocated: 10_000 });
    expect(await open(c, 'in', [fa], releasedOn)).toEqual([80_000]);
    for (const d of [day(-35), day(-20), day(-1), releasedOn, day(10)]) await reconciles(c, 'in', [fa], d);
  });

  it('customer: allocated to invoice A, released, re-allocated to invoice B -> on A until the release day, on B from it', async () => {
    const c = await company();
    const a = await invoice(c, 100_000, day(-35)); // 120 000
    const b = await invoice(c, 50_000, day(-30)); // 60 000
    const p = await pay(c, 'in', 50_000, day(-25), [{ document_id: a, amount_centimes: 50_000 }]);
    await release(c, 'in', await allocationOf(p));
    await allocate(c, 'in', p, b, 40_000);

    expect(await open(c, 'in', [a, b], day(-20))).toEqual([70_000, 60_000]);
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 130_000, unallocated: 0 });
    expect(await open(c, 'in', [a, b], today)).toEqual([120_000, 20_000]);
    expect(await aging(c, 'in', today)).toMatchObject({ total: 140_000, unallocated: 10_000 });
    expect(await aging(c, 'in', day(10))).toMatchObject({ total: 140_000, unallocated: 10_000 });
    for (const d of [day(-28), day(-20), day(-1), today, day(10)]) await reconciles(c, 'in', [a, b], d);
  });

  it('supplier: allocated to bill A, released, re-allocated to bill B -> counted once on every day', async () => {
    const c = await company();
    const a = await bill(c, 120_000, 20_000, day(-35));
    const b = await bill(c, 60_000, 10_000, day(-30));
    const p = await pay(c, 'out', 50_000, day(-25), [{ document_id: a, amount_centimes: 50_000 }]);
    const releasedOn = await release(c, 'out', await allocationOf(p));
    expect(releasedOn).toBe(today);
    await allocate(c, 'out', p, b, 40_000);

    expect(await open(c, 'out', [a, b], day(-20))).toEqual([70_000, 60_000]);
    expect(await aging(c, 'out', day(-20))).toMatchObject({ total: 130_000, unallocated: 0 });
    expect(await open(c, 'out', [a, b], today)).toEqual([120_000, 20_000]);
    expect(await aging(c, 'out', today)).toMatchObject({ total: 140_000, unallocated: 10_000 });
    expect(await aging(c, 'out', day(10))).toMatchObject({ total: 140_000, unallocated: 10_000 });
    for (const d of [day(-28), day(-20), day(-1), today, day(10)]) await reconciles(c, 'out', [a, b], d);
  });

  it('customer RAS: the fiscal gross (net + certified RAS) moves from A to B on the release day, never on both', async () => {
    const c = await company();
    const a = await invoice(c, 100_000, day(-35), 'EQUIPMENT_WORKS');
    const b = await invoice(c, 100_000, day(-30), 'EQUIPMENT_WORKS');
    const p = await pay(c, 'in', 100_000, day(-25), [
      { document_id: a, amount_centimes: 100_000, fiscal: { gross_centimes: 120_000, certificate_ref: 'RAS-A-127' } },
    ]);
    expect(await open(c, 'in', [a, b], day(-20))).toEqual([0, 120_000]);
    await release(c, 'in', await allocationOf(p));
    await allocate(c, 'in', p, b, 100_000, { gross_centimes: 120_000, certificate_ref: 'RAS-B-127' });

    expect(await open(c, 'in', [a, b], day(-20))).toEqual([0, 120_000]);
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 120_000, unallocated: 0, credit: 0 });
    expect(await open(c, 'in', [a, b], today)).toEqual([120_000, 0]);
    expect(await aging(c, 'in', today)).toMatchObject({ total: 120_000, unallocated: 0, credit: 0 });
    for (const d of [day(-28), day(-20), today, day(10)]) await reconciles(c, 'in', [a, b], d);
  });

  it('supplier RAS: the fiscal gross moves from bill A to bill B on the release day, never on both', async () => {
    const c = await company();
    const a = await bill(c, 120_000, 20_000, day(-35), 'EQUIPMENT_WORKS');
    const b = await bill(c, 120_000, 20_000, day(-30), 'EQUIPMENT_WORKS');
    const p = await pay(c, 'out', 100_000, day(-25), [
      { document_id: a, amount_centimes: 100_000, fiscal: { gross_centimes: 120_000, certificate_ref: 'RAS-SA-127' } },
    ]);
    await release(c, 'out', await allocationOf(p));
    await allocate(c, 'out', p, b, 100_000, { gross_centimes: 120_000, certificate_ref: 'RAS-SB-127' });

    expect(await open(c, 'out', [a, b], day(-20))).toEqual([0, 120_000]);
    expect(await aging(c, 'out', day(-20))).toMatchObject({ total: 120_000, unallocated: 0, credit: 0 });
    expect(await open(c, 'out', [a, b], today)).toEqual([120_000, 0]);
    expect(await aging(c, 'out', today)).toMatchObject({ total: 120_000, unallocated: 0, credit: 0 });
    for (const d of [day(-28), day(-20), today, day(10)]) await reconciles(c, 'out', [a, b], d);
  });

  it('document side: a second payment on an invoice freed by a release counts from the release day (no paid-twice credit)', async () => {
    const c = await company();
    const a = await invoice(c, 50_000, day(-35)); // 60 000
    const p1 = await pay(c, 'in', 60_000, day(-30), [{ document_id: a, amount_centimes: 60_000 }]);
    const p2 = await pay(c, 'in', 60_000, day(-25));
    await release(c, 'in', await allocationOf(p1));
    await allocate(c, 'in', p2, a, 60_000);

    // Before the release day A was settled by p1 and p2 sat on account (p1's 60 000 now released: on account too
    // only from the release day).
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 0, unallocated: 60_000, credit: 0 });
    expect(await aging(c, 'in', today)).toMatchObject({ total: 0, unallocated: 60_000, credit: 0 });
    for (const d of [day(-20), today]) await reconciles(c, 'in', [a], d);
  });

  it('a re-allocation made days after the release counts from the release day: no overlap, no gap', async () => {
    const c = await company();
    const a = await invoice(c, 100_000, day(-35));
    const b = await invoice(c, 50_000, day(-30));
    const p = await pay(c, 'in', 50_000, day(-25), [{ document_id: a, amount_centimes: 50_000 }]);
    const first = await allocationOf(p);
    await release(c, 'in', first);
    await backdateRelease(first, 5);
    await allocate(c, 'in', p, b, 40_000);

    expect(await aging(c, 'in', day(-6))).toMatchObject({ total: 130_000, unallocated: 0 });
    expect(await open(c, 'in', [a, b], day(-5))).toEqual([120_000, 20_000]);
    expect(await aging(c, 'in', day(-5))).toMatchObject({ total: 140_000, unallocated: 10_000 });
    expect(await aging(c, 'in', day(-2))).toMatchObject({ total: 140_000, unallocated: 10_000 });
    for (const d of [day(-6), day(-5), day(-2), today]) await reconciles(c, 'in', [a, b], d);
  });

  it('an allocation never released keeps counting from max(payment, document date) (unchanged)', async () => {
    const c = await company();
    const p = await pay(c, 'in', 50_000, day(-40));
    const a = await invoice(c, 100_000, day(-30));
    await allocate(c, 'in', p, a, 50_000);
    expect(await aging(c, 'in', day(-35))).toMatchObject({ total: 0, unallocated: 50_000 });
    expect(await aging(c, 'in', day(-30))).toMatchObject({ total: 70_000, unallocated: 0 });
    expect(await aging(c, 'in', day(-20))).toMatchObject({ total: 70_000, unallocated: 0 });
  });

  it('bounce: a second payment dated before the bounce day, allocated to the invoice after it, settles it from the bounce day', async () => {
    const c = await company();
    const a = await invoice(c, 50_000, day(-40)); // 60 000
    const [chq] = await owner<{ id: string }>(
      c,
      "SELECT app.record_customer_payment_once($1, $2, 'cheque', 60000, $3, $4::jsonb, NULL, $5::jsonb) AS id",
      [
        randomUUID(),
        c.p.customer,
        day(-35),
        JSON.stringify({ number: 'CH-127', bank_name: 'Banque Test' }),
        JSON.stringify([{ document_id: a, amount_centimes: 60_000 }]),
      ],
    );
    await owner(c, "SELECT app.set_payment_status_once($1, $2, 'in', 'cleared', $3)", [randomUUID(), chq!.id, day(-33)]);
    const second = await pay(c, 'in', 60_000, day(-20));
    await owner(c, "SELECT app.set_payment_status_once($1, $2, 'in', 'bounced', $3)", [randomUUID(), chq!.id, day(-10)]);
    expect(await admin<{ d: string }>('SELECT released_on::text AS d FROM payment_allocations WHERE payment_id = $1', [chq!.id])).toEqual([
      { d: day(-10) },
    ]);
    await allocate(c, 'in', second, a, 60_000);

    // Before the bounce day: A settled by the cheque, the second payment on account, no "paid twice" credit.
    expect(await open(c, 'in', [a], day(-15))).toEqual([0]);
    expect(await aging(c, 'in', day(-15))).toMatchObject({ total: 0, unallocated: 60_000, credit: 0 });
    // From the bounce day: the cheque is out, A settled by the second payment.
    expect(await aging(c, 'in', day(-10))).toMatchObject({ total: 0, unallocated: 0, credit: 0 });
    expect(await aging(c, 'in', today)).toMatchObject({ total: 0, unallocated: 0, credit: 0 });
    for (const d of [day(-30), day(-15), day(-10), today]) await reconciles(c, 'in', [a], d);
  });

  it('over-hold (known behaviour): a held allocation waits for the release day even when the payment had free money', async () => {
    const c = await company();
    const a = await invoice(c, 100_000, day(-60)); // 120 000
    const b = await invoice(c, 50_000, day(-55)); // 60 000 ("February")
    const p = await pay(c, 'in', 100_000, day(-58));
    const first = await allocate(c, 'in', p, a, 30_000);
    await release(c, 'in', first);
    await backdateRelease(first, 30); // released "in March"
    await allocate(c, 'in', p, b, 40_000); // allocated "in April"

    // Documented limit: net open - unallocated unchanged, never negative. End of "February" shows B fully open and
    // 70 000 on account (ideal split: 40 000 on B, 30 000 on account; same net 80 000 = 180 000 - 100 000).
    const feb = await aging(c, 'in', day(-45));
    expect(await open(c, 'in', [a, b], day(-45))).toEqual([90_000, 60_000]);
    expect(feb).toMatchObject({ total: 150_000, unallocated: 70_000, credit: 0 });
    expect(feb.total - feb.unallocated).toBe(180_000 - 100_000);
    // From the release day the 40 000 counts on B.
    const now = await aging(c, 'in', today);
    expect(await open(c, 'in', [a, b], day(-30))).toEqual([120_000, 20_000]);
    expect(now).toMatchObject({ total: 140_000, unallocated: 60_000, credit: 0 });
    expect(now.total - now.unallocated).toBe(180_000 - 100_000);
    for (const d of [day(-45), day(-30), today]) await reconciles(c, 'in', [a, b], d);
  });
});
