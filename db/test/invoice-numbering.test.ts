// Plan 3 Task 10 (D5, Review Focus 1): sales invoice numbers never skip, are never reused and never
// go back in date.
//   - numbers are given only at posting (a draft has none, a cancelled draft leaves no gap);
//   - the year is the year of the INVOICE DATE, never of "now";
//   - document_date_guards: a date before the last posted one -> backdated (nothing consumed);
//   - a posting that fails late rolls back: number and guard are given back.
// The race part needs real Postgres (TEST_DATABASE_URL): PGlite has one connection, so it is skipped
// there (see db/README.md). Fixed past dates; invoices here are service lines (no stock), except the
// late-failure case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, chairLine, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

async function head(id: string): Promise<{ status: string; year: number | null; number: number | null; date: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; year: number | null; number: number | null; date: string | null }>(
      `SELECT status::text, year, number, to_char(invoice_date, 'YYYY-MM-DD') AS date FROM invoices WHERE id = $1`,
      [id],
    ),
  );
  return rows[0]!;
}

async function counter(company: string, year: number): Promise<number | null> {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>(`SELECT last_number AS n FROM document_counters WHERE company_id = $1 AND doc_type = 'sales_invoice' AND year = $2`, [
      company,
      year,
    ]),
  );
  return rows[0]?.n ?? null;
}

async function guard(company: string): Promise<string | null> {
  const rows = await t.asAdmin((q) =>
    q<{ d: string }>(`SELECT to_char(last_date, 'YYYY-MM-DD') AS d FROM document_date_guards WHERE company_id = $1 AND doc_type = 'sales_invoice'`, [
      company,
    ]),
  );
  return rows[0]?.d ?? null;
}

describe('sales invoice numbering: year of the invoice date, no backdating', () => {
  let c: InvoicingCo;

  beforeAll(async () => {
    c = await seedInvoicing(t, 'Atelier N1');
  });

  it('a draft has number NULL; 2024-12-30 -> 2024 / 1 (first invoice: text approved first)', async () => {
    const a = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000)], '2024-12-30');
    expect(await head(a)).toEqual({ status: 'draft', year: null, number: null, date: '2024-12-30' });
    await approveInvoiceText(t, c, a);
    expect(await postInvoice(t, c.as('office'), a)).toBe(1);
    expect(await head(a)).toEqual({ status: 'posted', year: 2024, number: 1, date: '2024-12-30' });
  });

  it('2025-01-02 -> 2025 / 1 (the year restarts with the invoice date)', async () => {
    const b = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000)], '2025-01-02');
    expect(await postInvoice(t, c.as('office'), b)).toBe(1);
    expect(await head(b)).toMatchObject({ year: 2025, number: 1 });
    expect(await guard(c.co.companyId)).toBe('2025-01-02');
  });

  it('2024-12-31 -> backdated; the 2024 counter is still 1, the draft keeps no number, the guard is unchanged', async () => {
    const x = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000)], '2024-12-31');
    await expect(postInvoice(t, c.as('office'), x)).rejects.toThrow('backdated');
    expect(await counter(c.co.companyId, 2024)).toBe(1);
    expect(await head(x)).toMatchObject({ status: 'draft', number: null });
    expect(await guard(c.co.companyId)).toBe('2025-01-02');
  });

  it('2025-01-02 again -> 2025 / 2 (same day is allowed)', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000)], '2025-01-02');
    expect(await postInvoice(t, c.as('office'), d)).toBe(2);
    expect(await head(d)).toMatchObject({ year: 2025, number: 2 });
  });

  it('dated tomorrow -> invalid_date, nothing consumed', async () => {
    const tomorrow = (await t.asAdmin((q) => q<{ d: string }>(`SELECT to_char(app.today() + 1, 'YYYY-MM-DD') AS d`)))[0]!.d;
    const x = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000)], tomorrow);
    await expect(postInvoice(t, c.as('office'), x)).rejects.toThrow('invalid_date');
    expect(await counter(c.co.companyId, Number(tomorrow.slice(0, 4)))).toBeNull();
    expect(await counter(c.co.companyId, 2025)).toBe(2);
    expect(await guard(c.co.companyId)).toBe('2025-01-02');
  });

  it('post A, cancel draft B, post C -> C is A + 1', async () => {
    const a = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-02-01');
    const b = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-02-01');
    const cc = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-02-01');
    const na = await postInvoice(t, c.as('office'), a);
    await t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [b]));
    expect(await head(b)).toMatchObject({ status: 'cancelled', number: null });
    expect(await postInvoice(t, c.as('office'), cc)).toBe(na + 1);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [cc]))).rejects.toThrow('already_decided');
  });

  it('a post that fails late (insufficient_stock on the on-the-spot delivery) consumes nothing', async () => {
    const before = await counter(c.co.companyId, 2025);
    const guardBefore = await guard(c.co.companyId);
    // No CHAIR in stock at all: the delivery made by post_invoice fails after the date guard and the number.
    const x = await createInvoice(t, c.as('office'), c.p.customer, [chairLine(c, 2, 10000)], '2025-03-01');
    await expect(postInvoice(t, c.as('office'), x, c.cat.warehouse)).rejects.toThrow('insufficient_stock');
    expect(await counter(c.co.companyId, 2025)).toBe(before);
    expect(await guard(c.co.companyId)).toBe(guardBefore);
    expect(await head(x)).toMatchObject({ status: 'draft', number: null });
    const deliveries = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM delivery_notes WHERE company_id = $1', [c.co.companyId]));
    expect(deliveries[0]!.n).toBe(0);
    const next = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-03-01');
    expect(await postInvoice(t, c.as('office'), next)).toBe((before ?? 0) + 1);
  });

  it('the date guard is per series: no credit note posted yet -> only the sales_invoice row', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ doc_type: string }>('SELECT doc_type FROM document_date_guards WHERE company_id = $1 ORDER BY doc_type', [c.co.companyId]),
    );
    expect(rows.map((r) => r.doc_type)).toEqual(['sales_invoice']);
  });

  it('document_date_guards: office (numbering.view) reads it, worker reads 0 rows, nobody writes it', async () => {
    expect((await t.asUser(c.as('office'), (q) => q('SELECT doc_type FROM document_date_guards'))).length).toBe(1);
    expect((await t.asUser(c.as('worker'), (q) => q('SELECT doc_type FROM document_date_guards'))).length).toBe(0);
    await expect(t.asUser(c.as('owner'), (q) => q(`UPDATE document_date_guards SET last_date = '2020-01-01'`))).rejects.toThrow(
      /permission denied/,
    );
  });
});

const url = process.env.TEST_DATABASE_URL;
const RACERS = 10;

describe.skipIf(!url)('two or more invoices posted at once (real Postgres)', () => {
  let c: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    c = await seedInvoicing(t, 'Atelier course');
    // The customer's first invoice (text check) is posted first, serially.
    const first = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-02-01');
    await approveInvoiceText(t, c, first);
    expect(await postInvoice(t, c.as('office'), first)).toBe(1);
    for (let i = 0; i < RACERS; i++) conns.push(await openPg(t.url as string));
  });

  afterAll(async () => {
    await Promise.all(conns.map((x) => x.close()));
  });

  async function begin(x: Db): Promise<void> {
    await x.exec('BEGIN');
    await x.exec('SET LOCAL ROLE app_user');
    await x.query(`SELECT set_config('app.user_id', $1, true)`, [c.co.userIds.office]);
    await x.query(`SELECT set_config('app.company_id', $1, true)`, [c.co.companyId]);
    await x.query(`SELECT set_config('app.device_id', '', true)`);
  }

  /** Each connection posts one draft in its own transaction; returns the number or the error code. */
  async function race(drafts: string[]): Promise<(number | string)[]> {
    await Promise.all(conns.map((x) => begin(x)));
    return Promise.all(
      conns.map(async (x, i) => {
        try {
          const rows = await x.query<{ n: number }>('SELECT app.post_invoice($1) AS n', [drafts[i]]);
          await x.exec('COMMIT');
          return Number(rows[0]?.n);
        } catch (err) {
          await x.exec('ROLLBACK');
          return err instanceof Error ? err.message : String(err);
        }
      }),
    );
  }

  it(`${RACERS} invoices of the same date posted at once get consecutive numbers 2..${RACERS + 1}`, async () => {
    const drafts: string[] = [];
    for (let i = 0; i < RACERS; i++) drafts.push(await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], '2025-03-01'));
    const got = await race(drafts);
    expect([...got].sort((a, b) => Number(a) - Number(b))).toEqual(Array.from({ length: RACERS }, (_, i) => i + 2));
    expect(await counter(c.co.companyId, 2025)).toBe(RACERS + 1);
    expect(await guard(c.co.companyId)).toBe('2025-03-01');
  });

  it('invoices of different dates posted at once: numbers stay gap-free and in date order; losers get backdated', async () => {
    const dates = Array.from({ length: RACERS }, (_, i) => `2025-04-${String(RACERS - i).padStart(2, '0')}`); // newest first
    const drafts: string[] = [];
    for (const d of dates) drafts.push(await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)], d));
    const got = await race(drafts);
    const errors = got.filter((g) => typeof g === 'string');
    expect(errors.every((e) => String(e).includes('backdated'))).toBe(true);
    const won = got.filter((g): g is number => typeof g === 'number').sort((a, b) => a - b);
    expect(won.length).toBeGreaterThanOrEqual(1);
    expect(won).toEqual(Array.from({ length: won.length }, (_, i) => RACERS + 2 + i));
    const rows = await t.asAdmin((q) =>
      q<{ number: number; d: string }>(
        `SELECT number, to_char(invoice_date, 'YYYY-MM-DD') AS d FROM invoices
          WHERE company_id = $1 AND kind = 'invoice' AND status = 'posted' AND year = 2025 ORDER BY number`,
        [c.co.companyId],
      ),
    );
    expect(rows.map((r) => r.number)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.d >= rows[i - 1]!.d).toBe(true);
    expect(await guard(c.co.companyId)).toBe(rows[rows.length - 1]!.d);
  });
});
